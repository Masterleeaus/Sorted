import LoginForm from "./LoginForm";
import { FIELD_SIGN_IN_ERRORS, FIELD_START_PATH, isCentralSignInEnabled, type FieldSignInError } from "@/lib/central/field-sign-in";

export const dynamic = "force-dynamic";

/** Messages for a refused sign-in through Titan Central. Codes only come from Sorted's own callback. */
const CENTRAL_ERROR_MESSAGES: Record<FieldSignInError, string> = {
  account_link_required: "Your Titan login is not linked to a Sorted account yet. Ask your company owner to link it.",
  central_access_denied: "Your company's plan does not include Sorted, or your access was removed.",
  central_sign_in_again: "Your Titan sign-in has expired. Please sign in again.",
  central_unavailable: "Titan sign-in is not available right now. Please try again shortly.",
  central_sign_in: "Titan sign-in did not finish. Please try again.",
};

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const code = typeof params.error === "string" ? params.error : null;
  const centralError = code && (FIELD_SIGN_IN_ERRORS as readonly string[]).includes(code)
    ? CENTRAL_ERROR_MESSAGES[code as FieldSignInError]
    : null;
  return (
    <LoginForm
      centralSignInHref={isCentralSignInEnabled(process.env) ? FIELD_START_PATH : null}
      initialError={centralError}
    />
  );
}
