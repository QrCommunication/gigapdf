import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) =>
    ({
      altLabel: "Texte alternatif",
      altHint: "Décrivez le contenu utile de l’image.",
      altSave: "Enregistrer la description",
      altSaving: "Enregistrement…",
      altSaved: "Description enregistrée.",
      altError: "Impossible d'enregistrer la description.",
    })[key] ?? key,
}));

import { ImageAltEditor } from "../image-alt-editor";

describe("ImageAltEditor", () => {
  it("saves the edited description on the selected image", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(
      <ImageAltEditor imageIndex={4} pageNumber={2} initialAlt="Logo initial" onSave={onSave} />
    );

    const field = screen.getByLabelText("Texte alternatif");
    await user.clear(field);
    await user.type(field, "Logo de la société");
    await user.click(screen.getByRole("button", { name: "Enregistrer la description" }));

    expect(onSave).toHaveBeenCalledWith({ page: 2, index: 4, alt: "Logo de la société" });
    expect(await screen.findByRole("status")).toHaveTextContent("Description enregistrée.");
  });

  it("does not submit an empty description", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn();
    render(<ImageAltEditor imageIndex={0} pageNumber={1} initialAlt="" onSave={onSave} />);

    await user.click(screen.getByRole("button", { name: "Enregistrer la description" }));
    expect(onSave).not.toHaveBeenCalled();
  });

  it("announces a failed save", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn().mockRejectedValue(new Error("network"));
    render(<ImageAltEditor imageIndex={1} pageNumber={1} initialAlt="Photo" onSave={onSave} />);

    await user.click(screen.getByRole("button", { name: "Enregistrer la description" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Impossible d'enregistrer la description."
    );
  });
});
