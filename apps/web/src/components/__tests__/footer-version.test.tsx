import { render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import appPackage from "../../../../../package.json";
import enginePackage from "../../../../../packages/pdf-engine/package.json";
import { Footer } from "../footer";

vi.mock("next-intl", () => ({
  useLocale: () => "fr",
  useTranslations: () => (key: string) => key,
}));

vi.mock("next/link", () => ({
  default: ({ children, href }: React.PropsWithChildren<{ href: string }>) => (
    <a href={href}>{children}</a>
  ),
}));

vi.mock("@/i18n/navigation", () => ({
  Link: ({ children, href }: React.PropsWithChildren<{ href: string }>) => (
    <a href={href}>{children}</a>
  ),
}));

vi.mock("@/components/logo", () => ({ Logo: () => <span>GigaPDF</span> }));

describe("Footer versions", () => {
  it("reads the application and library versions from their package manifests", () => {
    const { container } = render(<Footer />);
    const libVersion = enginePackage.dependencies["@qrcommunication/gigapdf-lib"];

    expect(container.textContent).toContain(`GigaPDF v${appPackage.version}`);
    expect(container.textContent).toContain(`lib v${libVersion}`);
  });
});
