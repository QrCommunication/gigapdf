"""Audit — GED full-text and semantic search (``GET /storage/documents?search=``
and ``POST /search/semantic``).

What this module pins down, against a real PostgreSQL:

* the index follows the document through its whole life cycle — import, text
  edit, rename, new version, duplicate, trash, permanent delete;
* search never returns a document the caller has no right to (another user's
  document, a trashed document);
* the three corpus shapes behave: a text PDF, a scanned document indexed
  through ``/ocr-blocks``, and an empty document;
* hostile input (tsquery operators, LIKE wildcards, very long queries) neither
  crashes nor widens the result set.
"""

from __future__ import annotations

from tests.integration.api.ged_audit_env import (
    PDF_BYTES_V2,
    PNG_BYTES,
    STORAGE_PREFIX,
)

OWNER = "search-owner-1"
OTHER = "search-other-1"


# ── Index freshness ──────────────────────────────────────────────────────


def test_import_indexes_name_and_extracted_text(ged) -> None:
    """A freshly imported document is found by its name AND by its content."""
    ged.as_user(OWNER)
    doc = ged.upload("Contrat 2026.pdf", extracted_text="clause de resiliation anticipée")

    assert ged.search_ids("Contrat") == [doc["stored_document_id"]]
    assert ged.search_ids("resiliation") == [doc["stored_document_id"]]
    # A word that is in neither the name nor the text is not a match.
    assert ged.search_ids("avenant") == []


def test_search_ignores_accents(ged) -> None:
    """« resiliation » must find « résiliation » — in the content AND the name.

    The full-text index folds accents on both sides (stored material and
    query), so a user who types without accents still finds the document.
    """
    ged.as_user(OWNER)
    doc = ged.upload("Résumé.pdf", extracted_text="clause de résiliation anticipée")
    doc_id = doc["stored_document_id"]

    assert ged.search_ids("resiliation") == [doc_id]
    assert ged.search_ids("résiliation") == [doc_id]
    assert ged.search_ids("RÉSILIATION") == [doc_id]
    # The name goes through the substring match, folded the same way.
    assert ged.search_ids("resume") == [doc_id]
    assert ged.search_ids("Résumé") == [doc_id]
    # …and folding must not invent matches.
    assert ged.search_ids("avenant") == []


def test_search_folds_ligatures(ged) -> None:
    """« oeuvre » finds « œuvre », « strasse » finds « Straße »."""
    ged.as_user(OWNER)
    doc = ged.upload("Contrat.pdf", extracted_text="œuvre et sœur, Straße, æther")
    doc_id = doc["stored_document_id"]

    assert ged.search_ids("oeuvre") == [doc_id]
    assert ged.search_ids("soeur") == [doc_id]
    assert ged.search_ids("strasse") == [doc_id]
    assert ged.search_ids("aether") == [doc_id]
    # …and the ligature itself still matches.
    assert ged.search_ids("œuvre") == [doc_id]


def test_search_folds_greek_and_cyrillic_diacritics(ged) -> None:
    """Tonos/dialytika and ë/ў fold to the base letter, within the script."""
    ged.as_user(OWNER)
    doc = ged.upload("Notes.pdf", extracted_text="Αθήνα, ёлка, Ўзбек")
    doc_id = doc["stored_document_id"]

    assert ged.search_ids("αθηνα") == [doc_id]
    assert ged.search_ids("елка") == [doc_id]
    assert ged.search_ids("узбек") == [doc_id]
    # No transliteration across scripts: Latin "athina" must NOT match Greek.
    assert ged.search_ids("athina") == []


def test_search_folds_non_diacritic_letterforms(ged) -> None:
    """Letters that are not diacritic variants still fold to a stable form.

    þ/ð (Icelandic), ə (schwa), the Greek variant letterforms and the archaic
    Cyrillic ѐ/ѝ/ѳ are distinct letters, not accents — but a search must not
    depend on which of them the author typed.
    """
    ged.as_user(OWNER)
    doc = ged.upload(
        "Lettres.pdf",
        extracted_text="Þór, ðetta, əpəl, ϐϑϕϖϰϱϵ, ѐѝѳ",
    )
    doc_id = doc["stored_document_id"]

    assert ged.search_ids("thor") == [doc_id]  # þ → th (expansion)
    assert ged.search_ids("detta") == [doc_id]  # ð → d
    assert ged.search_ids("epel") == [doc_id]  # ə → e
    assert ged.search_ids("βθφπκρε") == [doc_id]  # Greek variant letterforms
    assert ged.search_ids("еиф") == [doc_id]  # archaic Cyrillic ѐ ѝ ѳ
    # …and the original spelling still matches (folding is symmetric).
    assert ged.search_ids("Þór") == [doc_id]
    assert ged.search_ids("avenant") == []


def test_cross_script_transliteration_is_not_applied(ged) -> None:
    """Latin « athina » must NOT match Greek « Αθήνα » — deliberately.

    Folding every script to Latin would make short common words collide
    across languages. Measured on the 154 most common Russian and Greek
    words, a standard transliteration maps « но » → "no", « не » → "ne",
    « ни » → "ni" and « есть » → "est": a search for the French word "no"
    would return every Russian document containing "но", and "est" would
    return every document containing "есть".

    Transliteration is therefore NOT applied; this test pins that decision so
    it cannot be reintroduced silently.
    """
    ged.as_user(OWNER)
    greek = ged.upload("Grec.pdf", extracted_text="Αθήνα")
    russian = ged.upload("Russe.pdf", extracted_text="но есть не ни")

    # Same-script folding still works…
    assert ged.search_ids("αθηνα") == [greek["stored_document_id"]]
    assert ged.search_ids("но") == [russian["stored_document_id"]]
    # …but no cross-script match, and no collision with French/English words.
    assert ged.search_ids("athina") == []
    assert ged.search_ids("no") == []
    assert ged.search_ids("est") == []
    assert ged.search_ids("ne") == []
    assert ged.search_ids("ni") == []


def test_search_folds_latin_extended_additional(ged) -> None:
    """Vietnamese and Nordic letters fold like the Latin-1 ones."""
    ged.as_user(OWNER)
    doc = ged.upload("Contacts.pdf", extracted_text="Nguyễn, København, Łódź")
    doc_id = doc["stored_document_id"]

    assert ged.search_ids("nguyen") == [doc_id]
    assert ged.search_ids("kobenhavn") == [doc_id]
    assert ged.search_ids("lodz") == [doc_id]
    assert ged.search_ids("avenant") == []


def test_the_search_index_is_usable_on_a_metadata_created_schema(ged) -> None:
    """``create_all`` must declare the same functional index as the migration.

    The application query matches the index expression; if the ORM declared a
    different one, a database created from the metadata would silently scan
    the table row by row.
    """
    from app.models.database import SEARCH_VECTOR_EXPRESSION, fold_sql

    ged.as_user(OWNER)
    ged.upload("Résumé.pdf", extracted_text="résiliation")

    indexes = ged.sql(
        "SELECT indexdef FROM pg_indexes WHERE tablename = 'stored_documents' "
        "AND indexname = 'idx_stored_documents_search_folded'"
    )
    assert indexes, "the folded search index is missing from the ORM schema"

    plan = ged.sql(
        "SET enable_seqscan = off; EXPLAIN (COSTS OFF) SELECT id FROM stored_documents "
        f"WHERE {SEARCH_VECTOR_EXPRESSION} @@ websearch_to_tsquery('simple', "
        f"{fold_sql(repr('resiliation'))})"
    )
    assert any("idx_stored_documents_search_folded" in str(row) for row in plan), plan


def test_index_follows_a_text_edit(ged) -> None:
    """Editing the extracted text re-indexes: the old wording stops matching."""
    ged.as_user(OWNER)
    doc = ged.upload("Rapport.pdf", extracted_text="chiffre d'affaires annuel")
    doc_id = doc["stored_document_id"]

    assert ged.search_ids("affaires") == [doc_id]

    response = ged.client.patch(
        f"{STORAGE_PREFIX}/documents/{doc_id}",
        json={"extracted_text": "benefice net consolide"},
    )
    assert response.status_code == 200, response.text

    assert ged.search_ids("benefice") == [doc_id]
    assert ged.search_ids("affaires") == [], "stale text still matches after an edit"


def test_clearing_the_text_purges_the_index(ged) -> None:
    """``extracted_text: null`` must leave no searchable residue."""
    ged.as_user(OWNER)
    doc = ged.upload("Notes.pdf", extracted_text="mot secret confidentiel")
    doc_id = doc["stored_document_id"]

    assert ged.search_ids("confidentiel") == [doc_id]

    response = ged.client.patch(
        f"{STORAGE_PREFIX}/documents/{doc_id}", json={"extracted_text": None}
    )
    assert response.status_code == 200, response.text

    assert ged.search_ids("confidentiel") == []
    assert ged.search_ids("Notes") == [doc_id], "the name stays searchable"
    # The semantic index must be purged too, not left with stale vectors.
    assert ged.semantic("confidentiel")["results"] == []


def test_rename_reindexes_the_name(ged) -> None:
    """The name is part of the search material: renaming moves it."""
    ged.as_user(OWNER)
    doc = ged.upload("Ancien titre.pdf", extracted_text="contenu stable")
    doc_id = doc["stored_document_id"]

    response = ged.client.patch(
        f"{STORAGE_PREFIX}/documents/{doc_id}", json={"name": "Nouveau titre.pdf"}
    )
    assert response.status_code == 200, response.text

    assert ged.search_ids("Nouveau") == [doc_id]
    assert ged.search_ids("Ancien") == []
    assert ged.search_ids("stable") == [doc_id]


def test_new_version_reindexes(ged) -> None:
    """A new version shipped with its text replaces the previous index."""
    ged.as_user(OWNER)
    doc = ged.upload("Devis.pdf", extracted_text="montant initial trois cents euros")
    doc_id = doc["stored_document_id"]

    response = ged.client.post(
        f"{STORAGE_PREFIX}/documents/{doc_id}/versions",
        files={"file": ("v2.pdf", PDF_BYTES_V2, "application/pdf")},
        data={"extracted_text": "montant revise mille euros"},
    )
    assert response.status_code == 200, response.text

    assert ged.search_ids("revise") == [doc_id]
    assert ged.search_ids("initial") == []


def test_new_version_without_text_is_reindexed_by_the_client(ged) -> None:
    """The editor saves a version without text, then re-indexes positioned blocks.

    ``POST /versions`` only rebuilds the index when the caller ships the new
    text, and the web editor does not: it re-indexes through ``/ocr-blocks``
    right after the save. This pins the end state of that flow — the search
    index describes the NEW version, not the previous one.
    """
    ged.as_user(OWNER)
    doc = ged.upload("Suivi.pdf", extracted_text="montant initial")
    doc_id = doc["stored_document_id"]

    response = ged.client.post(
        f"{STORAGE_PREFIX}/documents/{doc_id}/versions",
        files={"file": ("v2.pdf", PDF_BYTES_V2, "application/pdf")},
    )
    assert response.status_code == 200, response.text

    reindex = ged.client.post(
        f"{STORAGE_PREFIX}/documents/{doc_id}/ocr-blocks",
        json={"blocks": [{"page": 0, "text": "montant revise", "bbox": {}}]},
    )
    assert reindex.status_code == 200, reindex.text

    assert ged.search_ids("revise") == [doc_id]
    assert ged.search_ids("initial") == [], "the previous version's text is still indexed"


def test_duplicate_is_searchable(ged) -> None:
    """A duplicate keeps the full-text AND the semantic index of its source."""
    ged.as_user(OWNER)
    source = ged.upload("Facture.pdf", extracted_text="prestation de conseil")
    source_id = source["stored_document_id"]

    response = ged.client.post(f"{STORAGE_PREFIX}/documents/{source_id}/duplicate")
    assert response.status_code == 201, response.text
    copy_id = response.json()["data"]["stored_document_id"]

    assert set(ged.search_ids("conseil")) == {source_id, copy_id}

    semantic_ids = {hit["document_id"] for hit in ged.semantic("conseil")["results"]}
    assert copy_id in semantic_ids, "the duplicate has no semantic index"


# ── Deletion ─────────────────────────────────────────────────────────────


def test_trashed_document_leaves_the_search(ged) -> None:
    """A soft-deleted document is neither listed nor searchable."""
    ged.as_user(OWNER)
    doc = ged.upload("Archive.pdf", extracted_text="archive confidentielle")
    doc_id = doc["stored_document_id"]

    assert ged.search_ids("confidentielle") == [doc_id]

    response = ged.client.delete(f"{STORAGE_PREFIX}/documents/{doc_id}")
    assert response.status_code == 200, response.text

    assert ged.search_ids("confidentielle") == []
    assert ged.semantic("confidentielle")["results"] == []


def test_permanently_deleted_document_is_gone_from_search(ged) -> None:
    ged.as_user(OWNER)
    doc = ged.upload("Jetable.pdf", extracted_text="donnees jetables")
    doc_id = doc["stored_document_id"]

    response = ged.client.delete(
        f"{STORAGE_PREFIX}/documents/{doc_id}", params={"permanent": "true"}
    )
    assert response.status_code == 200, response.text

    assert ged.search_ids("jetables") == []
    assert ged.scalar("SELECT count(*) FROM stored_documents WHERE id = :id", id=doc_id) == 0
    assert ged.scalar(
        "SELECT count(*) FROM ocr_blocks WHERE document_id = :id", id=doc_id
    ) == 0


# ── Access control ───────────────────────────────────────────────────────


def test_search_never_returns_another_users_document(ged) -> None:
    """Full-text and semantic search are scoped to the caller's own documents."""
    ged.as_user(OWNER)
    ged.upload("Secret.pdf", extracted_text="code nucleaire confidentiel")

    ged.as_user(OTHER)
    assert ged.search_ids("nucleaire") == []
    assert ged.semantic("nucleaire")["results"] == []
    # Not even a partial name match.
    assert ged.search_ids("Secret") == []


def test_search_does_not_leak_a_shared_document_to_a_stranger(ged) -> None:
    """Being shared a document does not make it appear in a stranger's search."""
    ged.as_user(OWNER)
    ged.upload("Partage.pdf", extracted_text="document partage")

    ged.as_user(OTHER, email="other@example.com")
    assert ged.search_ids("partage") == []


def test_trashed_document_of_another_user_is_unreachable(ged) -> None:
    ged.as_user(OWNER)
    doc = ged.upload("Prive.pdf", extracted_text="contenu prive")
    doc_id = doc["stored_document_id"]
    ged.client.delete(f"{STORAGE_PREFIX}/documents/{doc_id}")

    ged.as_user(OTHER)
    assert ged.search_ids("prive") == []
    assert ged.list_documents(trashed="true")["items"] == []


# ── Corpus shapes ────────────────────────────────────────────────────────


def test_scanned_document_is_searchable_after_ocr_indexing(ged) -> None:
    """A scan (no text layer) becomes searchable through ``/ocr-blocks``."""
    ged.as_user(OWNER)
    doc = ged.upload(
        "Scan-001.png", content=PNG_BYTES, filename="scan.png"
    )
    doc_id = doc["stored_document_id"]

    # Nothing indexed yet: neither keyword nor semantic search can find it.
    assert ged.search_ids("facture") == []
    assert ged.semantic("facture")["results"] == []

    response = ged.client.post(
        f"{STORAGE_PREFIX}/documents/{doc_id}/ocr-blocks",
        json={
            "blocks": [
                {"page": 0, "text": "FACTURE N 2026-0042", "bbox": {"x": 1, "y": 2, "w": 3, "h": 4}},
                {"page": 0, "text": "Total du : 1250 euros", "bbox": {}},
            ]
        },
    )
    assert response.status_code == 200, response.text

    assert ged.search_ids("FACTURE") == [doc_id]
    assert ged.search_ids("1250") == [doc_id]

    hits = ged.semantic("facture")["results"]
    assert {hit["document_id"] for hit in hits} == {doc_id}
    # The best match is the block that actually carries the query word, with
    # its geometry, so the UI can highlight it on the rendered page.
    assert hits[0]["snippet"].startswith("FACTURE")
    assert hits[0]["page"] == 0
    assert hits[0]["bbox"] == {"x": 1.0, "y": 2.0, "w": 3.0, "h": 4.0}


def test_empty_document_is_searchable_by_name_only(ged) -> None:
    """A document with no text at all stays searchable by name, without error."""
    ged.as_user(OWNER)
    doc = ged.upload("Vide.pdf", extracted_text="")
    doc_id = doc["stored_document_id"]

    assert ged.search_ids("Vide") == [doc_id]
    assert ged.search_ids("quelconque") == []

    semantic = ged.semantic("quelconque")
    assert semantic["results"] == []
    assert semantic["semantic_search_available"] is True


def test_document_without_any_text_still_lists(ged) -> None:
    ged.as_user(OWNER)
    doc = ged.upload("Sans-texte.pdf")
    doc_id = doc["stored_document_id"]

    assert ged.search_ids("Sans") == [doc_id]
    assert ged.scalar(
        "SELECT extracted_text FROM stored_documents WHERE id = :id", id=doc_id
    ) in (None, "")


# ── Hostile / edge input ─────────────────────────────────────────────────


def test_search_survives_tsquery_operators(ged) -> None:
    """tsquery syntax and LIKE wildcards must not 500 nor widen the results."""
    ged.as_user(OWNER)
    doc = ged.upload("Budget.pdf", extracted_text="budget previsionnel")
    doc_id = doc["stored_document_id"]

    for query in ["budget & previsionnel", "budget | inexistant", "!budget", '"budget"',
                  "budget:*", "a" * 500, "%", "_", "'; DROP TABLE stored_documents; --"]:
        response = ged.client.get(
            f"{STORAGE_PREFIX}/documents", params={"search": query}
        )
        assert response.status_code == 200, f"{query!r} -> {response.status_code} {response.text}"
        ids = [item["stored_document_id"] for item in response.json()["data"]["items"]]
        assert set(ids) <= {doc_id}, f"{query!r} leaked {ids}"

    # The table is still there.
    assert ged.scalar("SELECT count(*) FROM stored_documents") == 1


def test_search_does_not_widen_the_result_set_with_wildcards(ged) -> None:
    """A bare ``%`` must not act as "match everything" beyond the caller's own rows."""
    ged.as_user(OWNER)
    ged.upload("Un.pdf", extracted_text="alpha")
    ged.as_user(OTHER)
    ged.upload("Deux.pdf", extracted_text="beta")

    ged.as_user(OWNER)
    ids = ged.search_ids("%")
    assert len(ids) == 1, ids


def test_search_combines_with_folder_and_tag_filters(ged) -> None:
    ged.as_user(OWNER)
    folder = ged.client.post(
        f"{STORAGE_PREFIX}/folders", json={"name": "Contrats"}
    ).json()["data"]
    folder_id = folder["folder_id"]

    in_folder = ged.upload("A.pdf", extracted_text="clause", folder_id=folder_id, tags=["legal"])
    ged.upload("B.pdf", extracted_text="clause", tags=["legal"])

    assert set(ged.search_ids("clause")) == {in_folder["stored_document_id"],
                                             ged.uploads[-1]["stored_document_id"]}
    assert ged.search_ids("clause", folder_id=folder_id) == [in_folder["stored_document_id"]]
    assert ged.search_ids("clause", tag="legal") == ged.search_ids("clause")
    assert ged.search_ids("clause", tag="inconnu") == []


def test_search_excludes_trashed_but_trash_listing_still_searches(ged) -> None:
    """``trashed=true`` searches inside the trash, and only the caller's."""
    ged.as_user(OWNER)
    doc = ged.upload("Corbeille.pdf", extracted_text="document supprime")
    doc_id = doc["stored_document_id"]
    ged.client.delete(f"{STORAGE_PREFIX}/documents/{doc_id}")

    assert ged.search_ids("supprime") == []
    assert ged.search_ids("supprime", trashed="true") == [doc_id]

    ged.as_user(OTHER)
    assert ged.search_ids("supprime", trashed="true") == []


def test_semantic_search_drops_irrelevant_blocks(ged) -> None:
    """A query with nothing to do with the corpus must return nothing.

    Cosine similarity is always defined, so without a relevance floor every
    block of the user's documents came back — an unrelated query returned
    arbitrary blocks with a score around 0.
    """
    ged.as_user(OWNER)
    doc = ged.upload("Facture.pdf", extracted_text="FACTURE N 2026-0042 total 1250 euros")
    doc_id = doc["stored_document_id"]

    relevant = ged.semantic("facture")
    assert [hit["document_id"] for hit in relevant["results"]] == [doc_id]
    assert relevant["results"][0]["score"] >= relevant["min_score"]

    noise = ged.semantic("recette de tarte aux pommes")
    assert noise["results"] == []
    assert noise["count"] == 0


def test_semantic_search_reports_its_relevance_floor(ged) -> None:
    """The floor is part of the contract: the client can filter on it."""
    ged.as_user(OWNER)
    ged.upload("Facture.pdf", extracted_text="FACTURE N 2026-0042")

    payload = ged.semantic("facture")
    assert payload["min_score"] == 0.25


def test_semantic_search_limit_is_honoured(ged) -> None:
    ged.as_user(OWNER)
    for index in range(3):
        ged.upload(f"Doc-{index}.pdf", extracted_text="meme contenu repetitif")

    hits = ged.semantic("repetitif", limit=2)["results"]
    assert len(hits) == 2
