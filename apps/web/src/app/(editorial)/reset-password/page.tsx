import { getResolvedSiteCopyCached } from "@/lib/ui/site-copy-server";
import type { Metadata } from "next";
import { connection } from "next/server";
import { ResetPasswordForm } from "@/components/auth/AuthForms";

export const instant = false;

export async function generateMetadata(): Promise<Metadata> {
  const catalog = await getResolvedSiteCopyCached();
  return {
    title: catalog.pages.auth.resetTitle,
    description: catalog.pages.auth.resetLead,
    robots: { index: false, follow: false },
  };
}

export default async function ResetPasswordPage() {
  await connection();
  return (
    <div className="py-[var(--spacing-1)]">
      <ResetPasswordForm />
    </div>
  );
}
