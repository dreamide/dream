import { OTPField } from "@base-ui/react/otp-field";
import { Minus } from "lucide-react";
import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

function InputOTP({ className, ...props }: OTPField.Root.Props) {
  return (
    <OTPField.Root
      data-slot="input-otp"
      className={cn(
        "flex w-fit max-w-full items-center gap-2 data-disabled:opacity-50",
        className,
      )}
      {...props}
    />
  );
}

function InputOTPGroup({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      data-slot="input-otp-group"
      className={cn("flex min-w-0 gap-1.5", className)}
      {...props}
    />
  );
}

function InputOTPSlot({ className, ...props }: OTPField.Input.Props) {
  return (
    <OTPField.Input
      data-slot="input-otp-slot"
      className={cn(
        "h-12 w-11 min-w-0 rounded-md border border-surface-400 bg-background text-center font-mono font-medium text-xl text-foreground shadow-xs outline-none transition-[border-color,box-shadow] focus:border-primary focus:ring-2 focus:ring-primary/40 disabled:cursor-not-allowed dark:border-surface-500 dark:focus:border-primary",
        className,
      )}
      {...props}
    />
  );
}

function InputOTPSeparator() {
  return (
    <Minus aria-hidden className="size-4 shrink-0 text-muted-foreground" />
  );
}

export { InputOTP, InputOTPGroup, InputOTPSeparator, InputOTPSlot };
