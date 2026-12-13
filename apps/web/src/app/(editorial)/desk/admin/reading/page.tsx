import { getResolvedSiteCopyCached } from "@/lib/ui/site-copy-server";
import { DeskNavigation } from "@/app/(editorial)/desk/DeskNavigation";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { requireDeskActor } from "@/app/(editorial)/desk/_data";
import {
  AdminReadingClient,
  type AdminReadingBookItem,
} from "@/components/desk/AdminReadingClient";
import { hasGrant } from "@/server/auth/management";
import { getDatabase } from "@/server/db";
import { listAdminReadingBooks } from "@/server/reading/admin";

export const instant = false;

export async function generateMetadata(): Promise<Metadata> {
  const catalog = await getResolvedSiteCopyCached();
  return {
    title: catalog.desk.admin.readingAdminHeading,
    robots: { index: false, follow: false },
  };
}

function normalizeAccessMode(value: unknown): AdminReadingBookItem["accessMode"] {
  return value === "concluded_members_readonly" ? "concluded_members_readonly" : "enrolled_only";
}

function normalizeCopyrightBasis(value: unknown): AdminReadingBookItem["copyrightBasis"] {
  if (value === "licensed" || value === "club_internal_study") {
    return value;
  }
  return "public_domain";
}

export default async function DeskAdminReadingPage() {
  const actor = await requireDeskActor("/desk/admin/reading");
  if (!(await hasGrant((await getDatabase()).client, actor.id, "reading"))) {
    redirect("/home");
  }

  const handle = await getDatabase();
  const books = await listAdminReadingBooks(handle.client);

  const initialBooks: AdminReadingBookItem[] = books.map((book) => ({
    id: book.id,
    slug: book.slug,
    title: book.title,
    bookAuthor: book.bookAuthor,
    introMarkdown: book.introMarkdown,
    scheduleWeeks: book.scheduleWeeks.map((week) => ({
      weekNumber: week.weekNumber,
      label: week.label,
      targetChapterIndex: week.targetChapterIndex,
      ...(week.dueAt ? { dueAt: week.dueAt } : {}),
    })),
    status: book.status,
    accessMode: normalizeAccessMode((book as { accessMode?: unknown }).accessMode),
    copyrightBasis: normalizeCopyrightBasis(book.copyrightBasis),
    copyrightNote: book.copyrightNote,
    deletedAt: book.deletedAt,
    takenDownAt: book.takenDownAt,
    totalChapters: book.totalChapters,
    enrolledMemberCount: book.enrolledMemberCount,
    totalSharedBubblesCount: book.totalSharedBubblesCount,
    createdDateLabel: book.createdDateLabel,
  }));

  return (
    <DeskNavigation actor={actor}>
      <AdminReadingClient
        actor={{ username: actor.username, role: actor.role }}
        initialBooks={initialBooks}
      />
    </DeskNavigation>
  );
}
