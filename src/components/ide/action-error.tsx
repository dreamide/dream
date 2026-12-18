import { Alert } from "@/components/ui/alert";

export function ActionError({
  error,
  announce = false,
}: {
  error?: string | null;
  announce?: boolean;
}) {
  if (!error) return null;
  const className =
    "min-w-0 wrap-anywhere whitespace-pre-wrap rounded-md border border-destructive-border bg-destructive-surface-muted px-3 py-2 text-left text-destructive text-sm";
  return announce ? (
    <Alert className={className} variant="destructive">
      {error}
    </Alert>
  ) : (
    <div className={className}>{error}</div>
  );
}
