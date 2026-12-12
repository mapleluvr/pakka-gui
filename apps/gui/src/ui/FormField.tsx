import { useId, type ReactNode } from "react";
import "./form-field.css";

export interface FormFieldControlProps {
  id: string;
  "aria-describedby"?: string;
  "aria-invalid"?: true;
  "aria-required"?: true;
}

export function FormField({
  label,
  hint,
  error,
  required = false,
  alertError = false,
  id,
  describedBy,
  className,
  action,
  children,
}: {
  label: string;
  hint?: string;
  error?: string | null;
  required?: boolean;
  /** Announce field-level validation failure immediately when no submit summary is used. */
  alertError?: boolean;
  id?: string;
  describedBy?: string;
  className?: string;
  action?: ReactNode;
  children: (control: FormFieldControlProps) => ReactNode;
}) {
  const generatedId = useId();
  const controlId = id ?? generatedId;
  const hintId = hint ? `${controlId}-hint` : undefined;
  const errorId = error ? `${controlId}-error` : undefined;
  const ariaDescribedBy = [describedBy, hintId, errorId].filter(Boolean).join(" ") || undefined;

  const controlProps: FormFieldControlProps = {
    id: controlId,
    ...(ariaDescribedBy ? { "aria-describedby": ariaDescribedBy } : {}),
    ...(error ? { "aria-invalid": true as const } : {}),
    ...(required ? { "aria-required": true as const } : {}),
  };

  return (
    <div className={className ? `field ${className}` : "field"}>
      <label htmlFor={controlId} className="field-label">
        {label}
        {required && (
          <span className="field-required" aria-hidden="true">
            {" "}
            *
          </span>
        )}
      </label>
      {children(controlProps)}
      {action}
      {hint && (
        <small id={hintId} className="muted field-hint">
          {hint}
        </small>
      )}
      {error && (
        <small
          id={errorId}
          className="error-text field-error"
          role={alertError ? "alert" : undefined}
        >
          {error}
        </small>
      )}
    </div>
  );
}

export function FormErrorSummary({
  message,
  items,
  className,
}: {
  message?: string | null;
  items?: readonly string[];
  className?: string;
}) {
  const list = items?.filter(Boolean) ?? [];
  if (!message && list.length === 0) return null;
  return (
    <div
      role="alert"
      className={
        className ? `form-error-summary error-text ${className}` : "form-error-summary error-text"
      }
    >
      {message && <p>{message}</p>}
      {list.length > 0 && (
        <ul>
          {list.map((item, index) => (
            <li key={index}>{item}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
