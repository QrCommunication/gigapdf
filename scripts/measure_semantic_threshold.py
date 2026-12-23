#!/usr/bin/env python3
"""Measure the cosine-similarity distribution of the embedding model.

Justifies ``_MIN_SIMILARITY`` in ``app/api/v1/search.py``: the relevance floor
below which a semantic hit is dropped. It uses the SAME model as the
application (``sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2``
through fastembed) and the same L2-normalised vectors, so the numbers are the
ones the API produces.

Run it again if the embedding model changes — the floor is only valid for the
model it was measured on:

    python scripts/measure_semantic_threshold.py

Result on 2026-12-23 (30 pairs + one unrelated query):

    relevant     min=0.260  median=0.539  max=0.902
    irrelevant   min=0.009  median=0.190  max=0.549
    noise        min=-0.101 median=0.000  max=0.101

    floor 0.25 → 15/15 relevant kept, 10/15 same-domain mismatches dropped,
                 13/13 unrelated blocks dropped
"""

from __future__ import annotations

import math
import os
import statistics

from fastembed import TextEmbedding

MODEL = "sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2"
CACHE_DIR = os.getenv("FASTEMBED_CACHE_DIR") or None


def cos(a: list[float], b: list[float]) -> float:
    return sum(x * y for x, y in zip(a, b, strict=True))


def normalize(vector) -> list[float]:
    """Same L2 normalisation as ``EmbeddingService._l2_normalize``."""
    values = [float(x) for x in vector]
    norm = math.sqrt(sum(v * v for v in values))
    if norm == 0.0:
        return values
    return [v / norm for v in values]


# (query, relevant passage) — paraphrases, keywords, cross-lingual.
RELEVANT = [
    ("facture", "FACTURE N° 2026-0042 — Total dû : 1 250,00 €"),
    ("montant à payer", "Total dû : 1 250,00 €"),
    ("résiliation du contrat", "Clause de résiliation anticipée du contrat"),
    ("combien coûte la prestation", "Montant de la prestation : 3 400 euros HT"),
    ("qui signe le document", "Signature du client : Jean Dupont"),
    ("date de la réunion", "La réunion aura lieu le 14 mars 2026"),
    ("invoice", "FACTURE N° 2026-0042 — Total dû : 1 250,00 €"),
    ("contract termination", "Clause de résiliation anticipée du contrat"),
    ("adresse du client", "Adresse : 12 rue de la Paix, 75002 Paris"),
    ("numéro de téléphone", "Téléphone : 01 23 45 67 89"),
    ("objet du courriel", "Objet : demande de renseignement sur nos services"),
    ("conditions de paiement", "Paiement à 30 jours fin de mois"),
    ("livraison", "Livraison prévue sous 48 heures"),
    ("garantie", "Garantie constructeur de 24 mois"),
    ("budget annuel", "Le budget annuel s'élève à 120 000 euros"),
]

# (query, unrelated passage) — same domain, different content.
IRRELEVANT = [
    ("facture", "Total dû : 1 250,00 €"),
    ("montant à payer", "Adresse : 12 rue de la Paix, 75002 Paris"),
    ("résiliation du contrat", "Livraison prévue sous 48 heures"),
    ("combien coûte la prestation", "La réunion aura lieu le 14 mars 2026"),
    ("qui signe le document", "Paiement à 30 jours fin de mois"),
    ("date de la réunion", "Garantie constructeur de 24 mois"),
    ("invoice", "Signature du client : Jean Dupont"),
    ("contract termination", "Téléphone : 01 23 45 67 89"),
    ("adresse du client", "Objet : demande de renseignement sur nos services"),
    ("numéro de téléphone", "Le budget annuel s'élève à 120 000 euros"),
    ("objet du courriel", "FACTURE N° 2026-0042 — Total dû : 1 250,00 €"),
    ("conditions de paiement", "Clause de résiliation anticipée du contrat"),
    ("livraison", "Montant de la prestation : 3 400 euros HT"),
    ("garantie", "La réunion aura lieu le 14 mars 2026"),
    ("budget annuel", "Livraison prévue sous 48 heures"),
]

# A query with nothing to do with the corpus at all.
NOISE_QUERY = "recette de tarte aux pommes"


def main() -> None:
    model = TextEmbedding(model_name=MODEL, cache_dir=CACHE_DIR)

    queries = sorted({q for q, _ in RELEVANT} | {q for q, _ in IRRELEVANT} | {NOISE_QUERY})
    passages = sorted({p for _, p in RELEVANT} | {p for _, p in IRRELEVANT})

    qvec = {q: normalize(v) for q, v in zip(queries, model.embed(queries), strict=True)}
    pvec = {p: normalize(v) for p, v in zip(passages, model.embed(passages), strict=True)}

    relevant = [float(cos(qvec[q], pvec[p])) for q, p in RELEVANT]
    irrelevant = [float(cos(qvec[q], pvec[p])) for q, p in IRRELEVANT]
    noise = [float(cos(qvec[NOISE_QUERY], pvec[p])) for p in passages]

    def describe(name: str, values: list[float]) -> None:
        ordered = sorted(values)
        print(
            f"{name:<12} n={len(values):<3} min={min(values):.3f} "
            f"p05={ordered[max(0, int(len(ordered) * 0.05))]:.3f} "
            f"median={statistics.median(values):.3f} "
            f"p95={ordered[min(len(ordered) - 1, int(len(ordered) * 0.95))]:.3f} "
            f"max={max(values):.3f}"
        )

    describe("relevant", relevant)
    describe("irrelevant", irrelevant)
    describe("unrelated", noise)

    print()
    for threshold in (0.15, 0.20, 0.25, 0.30, 0.35, 0.40, 0.45, 0.50):
        kept = sum(1 for value in relevant if value >= threshold)
        dropped = sum(1 for value in irrelevant if value >= threshold)
        noise_kept = sum(1 for value in noise if value >= threshold)
        print(
            f"floor {threshold:.2f} -> relevant kept {kept}/{len(relevant)}, "
            f"same-domain mismatches kept {dropped}/{len(irrelevant)}, "
            f"unrelated kept {noise_kept}/{len(noise)}"
        )

    print()
    print("weakest relevant:", [round(v, 3) for v in sorted(relevant)[:3]])
    print("strongest irrelevant:", [round(v, 3) for v in sorted(irrelevant, reverse=True)[:3]])


if __name__ == "__main__":
    main()
