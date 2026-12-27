import { useEffect, useId, useState, type FormEvent } from "react";

import { Button } from "@/components/ui/button";
import { AsyncButton } from "./AsyncButton";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useI18n } from "@/lib/i18n";
import type { BucketInfo } from "@/types";
import { Dialog } from "./Dialog";

type KeyDialogProps = {
  open: boolean;
  title: string;
  label: string;
  initialValue: string;
  hint?: string;
  submitLabel: string;
  busy: boolean;
  error: string | null;
  spinnerDelay?: number;
  buckets?: BucketInfo[];
  bucket?: string;
  onBucketChange?: (bucket: string) => void;
  onSubmit: (value: string) => void;
  onClose: () => void;
};

export function KeyDialog({
  open,
  title,
  label,
  initialValue,
  hint,
  submitLabel,
  busy,
  error,
  spinnerDelay,
  buckets,
  bucket,
  onBucketChange,
  onSubmit,
  onClose,
}: KeyDialogProps) {
  const formId = useId();
  const inputId = useId();
  const { t } = useI18n();
  const [value, setValue] = useState(initialValue);

  useEffect(() => {
    if (open) setValue(initialValue);
  }, [open, initialValue]);

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!busy) onSubmit(value);
  }

  return (
    <Dialog
      open={open}
      title={t(title)}
      onClose={() => {
        if (!busy) onClose();
      }}
      footer={
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
            {t("取消")}
          </Button>
          <AsyncButton type="submit" form={formId} busy={busy} spinnerDelay={spinnerDelay}>
            {t(submitLabel)}
          </AsyncButton>
        </div>
      }
    >
      <form id={formId} onSubmit={handleSubmit}>
        <FieldGroup>
          {buckets && buckets.length > 1 && onBucketChange ? (
            <Field>
              <FieldLabel htmlFor={`${inputId}-bucket`}>{t("目标存储桶")}</FieldLabel>
              <Select value={bucket} onValueChange={onBucketChange}>
                <SelectTrigger
                  id={`${inputId}-bucket`}
                  size="sm"
                  className="h-8 w-full py-0 text-xs"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {buckets.map((item) => (
                    <SelectItem key={item.name} value={item.name}>
                      {item.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          ) : null}
          <Field data-invalid={Boolean(error)}>
            <FieldLabel htmlFor={inputId}>{t(label)}</FieldLabel>
            <Input
              id={inputId}
              value={value}
              onChange={(event) => setValue(event.target.value)}
              autoFocus
              spellCheck={false}
              disabled={busy}
              aria-invalid={Boolean(error)}
            />
            {hint ? <FieldDescription>{hint}</FieldDescription> : null}
            <FieldError reserveSpace>{error}</FieldError>
          </Field>
        </FieldGroup>
      </form>
    </Dialog>
  );
}
