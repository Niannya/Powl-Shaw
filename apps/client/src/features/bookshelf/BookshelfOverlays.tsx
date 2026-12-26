import { lazy } from "react";
import type { BookJourneyActions } from "./BookJourney";
import type { BookMetadataPatch } from "./BookMetadataDialog";
import type { ShelfBook, ShelfGroup } from "@/ports/types";

const BookActionSheet = lazy(() =>
  import("./BookActionSheet").then((module) => ({ default: module.BookActionSheet })),
);
const BookDetailSheet = lazy(() =>
  import("./BookDetailSheet").then((module) => ({ default: module.BookDetailSheet })),
);
const BookMetadataDialog = lazy(() =>
  import("./BookMetadataDialog").then((module) => ({ default: module.BookMetadataDialog })),
);
const GroupManagerDialog = lazy(() =>
  import("./GroupManagerDialog").then((module) => ({ default: module.GroupManagerDialog })),
);

export function BookshelfOverlays({
  activeMenuBook,
  detailBook,
  editBook,
  groupDialogOpen,
  groupTargetIds,
  groups,
  onCloseActions,
  onCloseDetail,
  onCloseEdit,
  onCloseGroups,
  onOpenBook,
  onOpenBookAtLocation,
  onLoadBookJourney,
  onOpenDetail,
  onEditMetadata,
  onManageGroups,
  onDownload,
  onRelink,
  onToggleFinished,
  onResetProgress,
  onRemove,
  removeBusy,
  onSaveMetadata,
  onCreateGroup,
  onDeleteGroup,
  onAssignGroup,
}: BookJourneyActions &
  Readonly<{
    activeMenuBook: ShelfBook | null;
    detailBook: ShelfBook | null;
    editBook: ShelfBook | null;
    groupDialogOpen: boolean;
    groupTargetIds: readonly string[] | null;
    groups: readonly ShelfGroup[];
    onCloseActions: () => void;
    onCloseDetail: () => void;
    onCloseEdit: () => void;
    onCloseGroups: () => void;
    onOpenBook: (book: ShelfBook) => void;
    onOpenDetail: () => void;
    onEditMetadata: () => void;
    onManageGroups: () => void;
    onDownload: (book: ShelfBook) => Promise<void>;
    onRelink: (book: ShelfBook) => Promise<void>;
    onToggleFinished: (book: ShelfBook) => Promise<void>;
    onResetProgress: (book: ShelfBook) => Promise<void>;
    onRemove: (book: ShelfBook) => Promise<void>;
    removeBusy: boolean;
    onSaveMetadata: (book: ShelfBook, patch: BookMetadataPatch) => Promise<void>;
    onCreateGroup: (name: string) => Promise<void>;
    onDeleteGroup: (id: string) => Promise<void>;
    onAssignGroup: (bookIds: readonly string[], groupId: string | null) => Promise<void>;
  }>) {
  const actionsFor = (book: ShelfBook) => ({
    book,
    onEditMetadata,
    onManageGroups,
    onDownload: () => onDownload(book),
    onRelink: () => onRelink(book),
    onToggleFinished: () => onToggleFinished(book),
    onResetProgress: () => onResetProgress(book),
    onRemove: () => onRemove(book),
    removeBusy,
  });

  if (activeMenuBook) {
    return (
      <BookActionSheet
        {...actionsFor(activeMenuBook)}
        open
        onClose={onCloseActions}
        onOpenDetail={onOpenDetail}
      />
    );
  }
  if (detailBook) {
    return (
      <BookDetailSheet
        {...actionsFor(detailBook)}
        onClose={onCloseDetail}
        onOpenBook={onOpenBook}
        onOpenBookAtLocation={onOpenBookAtLocation}
        onLoadBookJourney={onLoadBookJourney}
      />
    );
  }
  if (editBook) {
    return (
      <BookMetadataDialog
        book={editBook}
        onClose={onCloseEdit}
        onSave={(patch) => onSaveMetadata(editBook, patch)}
      />
    );
  }
  if (groupDialogOpen) {
    return (
      <GroupManagerDialog
        open
        groups={groups}
        selectedIds={groupTargetIds}
        onClose={onCloseGroups}
        onCreateGroup={onCreateGroup}
        onDeleteGroup={onDeleteGroup}
        onAssignGroup={onAssignGroup}
      />
    );
  }
  return null;
}
