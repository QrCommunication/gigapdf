/**
 * pages-sidebar-virtualization.test.tsx
 *
 * Perf — sur de très gros documents (ex. 5000 pages), la sidebar montait
 * 5000 cartes × ~7 boutons dans le DOM et le navigateur payait le
 * layout/paint de chacune. Correctif retenu : `content-visibility: auto`
 * + `contain-intrinsic-size` par carte (skip du rendu hors viewport,
 * estimation de hauteur pour la stabilité du scroll), SANS virtualisation
 * DOM — toutes les cartes restent montées, navigables et accessibles.
 *
 * Ces tests vérifient la présence et la cohérence du marquage CSS ainsi que
 * la non-régression fonctionnelle ; ils ne prétendent PAS mesurer le coût
 * DOM réel (jsdom ne fait ni layout ni paint).
 */
import React from "react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, cleanup, fireEvent } from "@testing-library/react";
import type { PageObject } from "@giga-pdf/types";

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));

import { PagesSidebar } from "../pages-sidebar";

afterEach(cleanup);

const PORTRAIT = { width: 595, height: 842, rotation: 0 };
const LANDSCAPE = { width: 842, height: 595, rotation: 0 };

function makePages(
  count: number,
  dimensions: { width: number; height: number; rotation: number } = PORTRAIT,
): PageObject[] {
  return Array.from({ length: count }, (_, i) => ({
    pageId: `p${i + 1}`,
    pageNumber: i + 1,
    dimensions,
  })) as unknown as PageObject[];
}

function intrinsicSizeOf(card: Element): { width: number; height: number } {
  const cis = (card as HTMLElement).style.containIntrinsicSize;
  const match = cis.match(/auto (\d+)px auto (\d+)px/);
  expect(match, `contain-intrinsic-size inattendu: "${cis}"`).not.toBeNull();
  return { width: Number(match![1]), height: Number(match![2]) };
}

describe("PagesSidebar — content-visibility sur très gros documents", () => {
  it("marque chacune des 5000 cartes avec content-visibility:auto et un contain-intrinsic-size estimé", () => {
    const { container } = render(
      <PagesSidebar
        pages={makePages(5000)}
        currentPageIndex={0}
        onPageSelect={vi.fn()}
      />,
    );
    const cards = container.querySelectorAll(".page-thumbnail");
    // Choix délibéré : pas de virtualisation DOM, les 5000 cartes restent
    // montées — c'est le navigateur qui skippe le rendu hors viewport.
    expect(cards).toHaveLength(5000);
    for (const card of cards) {
      const el = card as HTMLElement;
      expect(el.style.contentVisibility).toBe("auto");
      const { width, height } = intrinsicSizeOf(card);
      expect(width).toBeGreaterThan(0);
      // Portrait 595×842 → hauteur estimée > largeur estimée.
      expect(height).toBeGreaterThan(width);
    }
  });

  it("adapte l'estimation contain-intrinsic-size à l'orientation de la page", () => {
    const pages = [
      { pageId: "p1", pageNumber: 1, dimensions: PORTRAIT },
      { pageId: "p2", pageNumber: 2, dimensions: LANDSCAPE },
    ] as unknown as PageObject[];
    const { container } = render(
      <PagesSidebar pages={pages} currentPageIndex={0} onPageSelect={vi.fn()} />,
    );
    const cards = container.querySelectorAll(".page-thumbnail");
    expect(cards).toHaveLength(2);
    const portrait = intrinsicSizeOf(cards[0]!);
    const landscape = intrinsicSizeOf(cards[1]!);
    expect(landscape.height).toBeLessThan(portrait.height);
    expect(landscape.width).toBe(portrait.width);
  });

  it("préserve navigation, sélection et aspect ratio avec 5000 pages", () => {
    const onPageSelect = vi.fn();
    const { container } = render(
      <PagesSidebar
        pages={makePages(5000)}
        currentPageIndex={4999}
        onPageSelect={onPageSelect}
      />,
    );
    const cards = container.querySelectorAll(".page-thumbnail");
    const last = cards[4999] as HTMLElement;

    // Navigation : clic sur la dernière carte.
    fireEvent.click(last);
    expect(onPageSelect).toHaveBeenCalledWith(4999);

    // Sélection courante toujours matérialisée.
    expect(last.className).toContain("border-primary");

    // Hauteur / aspectRatio du conteneur de preview préservés.
    const preview = last.querySelector('[style*="aspect-ratio"]') as HTMLElement;
    expect(preview).not.toBeNull();
    expect(preview.style.aspectRatio).toBe("595 / 842");
  });

  it("conserve les 7 actions avec leurs intitulés sur une page intermédiaire", () => {
    const { container } = render(
      <PagesSidebar
        pages={makePages(3)}
        currentPageIndex={0}
        onPageSelect={vi.fn()}
        onPageAdd={vi.fn()}
        onPageDelete={vi.fn()}
        onPageReorder={vi.fn()}
        onPageDuplicate={vi.fn()}
        onPageRotate={vi.fn()}
        onPageExtract={vi.fn()}
        onPageResize={vi.fn()}
      />,
    );
    const middle = container.querySelectorAll(".page-thumbnail")[1] as HTMLElement;
    const titles = Array.from(middle.querySelectorAll("button")).map((b) =>
      b.getAttribute("title"),
    );
    expect(titles).toHaveLength(7);
    expect(titles).toEqual(
      expect.arrayContaining([
        "moveUp",
        "moveDown",
        "duplicate",
        "rotate",
        "resize",
        "extract",
        "delete",
      ]),
    );
  });
});
