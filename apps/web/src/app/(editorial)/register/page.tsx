import { getResolvedSiteCopyCached } from "@/lib/ui/site-copy-server";
import type { Metadata } from "next";
import { connection } from "next/server";
import { RegisterForm } from "@/components/auth/AuthForms";

export const instant = false;

export async function generateMetadata(): Promise<Metadata> {
  const catalog = await getResolvedSiteCopyCached();
  return {
    title: catalog.pages.auth.registerTitle,
    description: catalog.pages.auth.registerLead,
    robots: { index: false, follow: false },
  };
}

export default async function RegisterPage() {
  await connection();
  return (
    <div className="py-[var(--spacing-1)]">
      <RegisterForm />
    </div>
  );
}
