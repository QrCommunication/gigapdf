import { APP_VERSION, LIB_VERSION } from "@/lib/version";

export function VersionLabel({ className }: { className?: string }) {
  return (
    <span className={className}>
      GigaPDF v{APP_VERSION}
      <span aria-hidden="true" className="mx-2 text-muted-foreground/50">
        ·
      </span>
      lib v{LIB_VERSION}
    </span>
  );
}
