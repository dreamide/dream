import { ArrowLeft, ArrowRight } from "lucide-react";
import { useTranslations } from "next-intl";
import { type ReactNode, useEffect, useId, useState } from "react";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  InputOTP,
  InputOTPGroup,
  InputOTPSeparator,
  InputOTPSlot,
} from "@/components/ui/input-otp";
import { Progress, ProgressLabel } from "@/components/ui/progress";
import type { HostConnectionResult } from "@/types/ide";

const PAIRING_CODE_LENGTH = 8;

// Match the Host's Crockford base32 aliases for characters that look alike.
const normalizeCode = (value: string) =>
  value
    .toUpperCase()
    .replace(/O/g, "0")
    .replace(/[IL]/g, "1")
    .replace(/U/g, "");

function PairingCodeGroup() {
  return (
    <InputOTPGroup>
      <InputOTPSlot />
      <InputOTPSlot />
      <InputOTPSlot />
      <InputOTPSlot />
    </InputOTPGroup>
  );
}

function PairingHelp() {
  const t = useTranslations("settings");
  return (
    <Accordion className="-mb-3 border-t">
      <AccordionItem>
        <AccordionTrigger className="items-center gap-3 py-3 text-muted-foreground text-xs">
          {t("hostPairGuide")}
        </AccordionTrigger>
        <AccordionContent className="space-y-3 pb-0 text-sm">
          <div className="text-muted-foreground">{t("hostPairHelp")}</div>
          <div className="space-y-2 rounded-md bg-muted p-3 text-xs select-text wrap-anywhere">
            <code className="block">dream-host pair</code>
            <code className="block">
              dream-host pair --scopes view,operate,manage
            </code>
          </div>
        </AccordionContent>
      </AccordionItem>
    </Accordion>
  );
}

export function isHostRename(address: string, editing?: string) {
  return Boolean(
    editing && URL.canParse(address) && new URL(address).href === `${editing}/`,
  );
}

export function ExternalHostSetup({
  origin,
  name,
  editing,
  onNameChange,
  currentOrigin,
  result,
  pending,
  onCancel,
  onAddressChange,
  onConnect,
}: {
  origin: string;
  name: string;
  editing?: string;
  onNameChange: (name: string) => void;
  currentOrigin: string;
  result: HostConnectionResult;
  pending: ReactNode;
  onCancel?: () => void;
  onAddressChange: (origin: string) => void;
  onConnect: (code?: string) => Promise<void>;
}) {
  const t = useTranslations("settings");
  const common = useTranslations("common");
  const connection = useTranslations("hostConnection");
  const id = useId();
  const [code, setCode] = useState("");
  const [trusted, setTrusted] = useState(false);
  const [verified, setVerified] = useState<string | null>(null);
  const { replacement, needsCode } = result;
  const address = origin.trim();
  const step =
    replacement && verified !== replacement.fingerprint
      ? "verify"
      : needsCode || replacement
        ? "pair"
        : "address";
  const rename = step === "address" && isHostRename(address, editing);
  const reconnect =
    step === "address" && currentOrigin && address === currentOrigin;
  const total = replacement ? 3 : 2;
  const position = step === "address" ? 1 : step === "verify" ? 2 : total;
  const busy = Boolean(pending);
  const ready =
    step === "address"
      ? Boolean(address)
      : step === "verify"
        ? trusted
        : code.length === PAIRING_CODE_LENGTH;

  const fieldId = `${id}-${step}`;
  useEffect(() => {
    if (!busy) document.getElementById(fieldId)?.focus();
  }, [busy, fieldId]);

  function back() {
    setCode("");
    setVerified(null);
    setTrusted(false);
    if (step !== "pair" || !replacement) onAddressChange(origin);
  }

  return (
    <div className="min-w-0 space-y-5">
      <Progress
        value={position}
        max={total}
        className="items-center gap-2.5 *:data-[slot=progress-track]:h-1"
      >
        <ProgressLabel className="font-medium text-base">
          {editing ? t("editHost") : t("connectHost")}
        </ProgressLabel>
        <span className="ml-auto text-muted-foreground text-xs tabular-nums">
          {position} / {total}
        </span>
      </Progress>
      <form
        className="space-y-5"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (busy || !ready) return;
          if (step === "verify" && replacement) {
            setVerified(replacement.fingerprint);
            return;
          }
          void onConnect(step === "pair" ? code : undefined);
          setCode("");
        }}
      >
        {step === "address" ? (
          <>
            <Field className="gap-2">
              <FieldLabel htmlFor={fieldId}>{t("hostAddress")}</FieldLabel>
              <Input
                id={fieldId}
                type="url"
                placeholder="https://dream.example.com"
                disabled={busy}
                value={origin}
                onChange={(event) => onAddressChange(event.target.value)}
              />
            </Field>
            <Field className="gap-2">
              <FieldLabel htmlFor={id}>{common("name")}</FieldLabel>
              <Input
                id={id}
                disabled={busy}
                value={name}
                maxLength={80}
                placeholder={
                  address.replace(/^https:\/\//i, "") || "dream.example.com"
                }
                onChange={(event) => onNameChange(event.target.value)}
              />
            </Field>
          </>
        ) : step === "verify" && replacement ? (
          <div className="space-y-3">
            <p className="font-medium wrap-anywhere">{address}</p>
            <code className="block rounded-md bg-muted p-3 text-xs select-text wrap-anywhere">
              {replacement.hostId} · {replacement.fingerprint}
            </code>
            <FieldLabel className="items-start gap-2 leading-5">
              <Checkbox
                id={fieldId}
                checked={trusted}
                onCheckedChange={setTrusted}
                className="mt-0.5"
              />
              {t("hostTrust")}
            </FieldLabel>
          </div>
        ) : (
          <div className="flex flex-col items-center gap-4 text-center">
            <div className="space-y-1">
              <FieldLabel htmlFor={fieldId} className="mx-auto">
                {t("hostPairCode")}
              </FieldLabel>
              <p className="text-muted-foreground text-xs wrap-anywhere">
                {address}
              </p>
            </div>
            <InputOTP
              id={fieldId}
              length={PAIRING_CODE_LENGTH}
              validationType="alphanumeric"
              normalizeValue={normalizeCode}
              disabled={busy}
              value={code}
              onValueChange={setCode}
            >
              <PairingCodeGroup />
              <InputOTPSeparator />
              <PairingCodeGroup />
            </InputOTP>
          </div>
        )}
        {pending || (
          <div className="flex flex-wrap items-center justify-center gap-2">
            {step !== "address" && (
              <Button type="button" variant="ghost" onClick={back}>
                <ArrowLeft />
                {common("back")}
              </Button>
            )}
            {step === "address" && onCancel && (
              <Button type="button" variant="ghost" onClick={onCancel}>
                {common("cancel")}
              </Button>
            )}
            <Button
              type="submit"
              disabled={!ready}
              className={
                step === "address" && !onCancel ? "w-full" : "min-w-28"
              }
            >
              {rename
                ? common("save")
                : reconnect
                  ? connection("reconnect")
                  : step === "pair"
                    ? t("hostConnect")
                    : t("hostContinue")}
              {!rename && !reconnect && step !== "pair" && <ArrowRight />}
            </Button>
          </div>
        )}
        {!busy && !code && (
          <FieldError className="text-center wrap-anywhere">
            {result.message}
          </FieldError>
        )}
      </form>
      {step === "pair" && <PairingHelp />}
    </div>
  );
}
