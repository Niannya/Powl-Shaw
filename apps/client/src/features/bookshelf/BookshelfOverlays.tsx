import { BookActionSheet } from "./BookActionSheet";
import { BookDetailSheet } from "./BookDetailSheet";
import type { BookJourneyActions } from "./BookJourney";
import { BookMetadataDialog, type BookMetadataPatch } from "./BookMetadataDialog";
import { GroupManagerDialog } from "./GroupManagerDialog";
import type { ShelfBook, ShelfGroup } from "@/ports/types";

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
    onSaveMetadata: (book: ShelfBook, patch: BookMetadataPatch) => Promise<void>;
    onCreateGroup: (name: string) => Promise<void>;
    onDeleteGroup: (id: string) => Promise<void>;
    onAssignGroup: (bookIds: readonly string[], groupId: string | null) => Promise<void>;
  }>) {
  return (
    <>
      <BookActionSheet
        book={activeMenuBook}
        open={Boolean(activeMenuBook)}
        onClose={onCloseActions}
        onOpenDetail={onOpenDetail}
        onEditMetadata={onEditMetadata}
        onManageGroups={onManageGroups}
        onDownload={async () => {
          if (activeMenuBook) await onDownload(activeMenuBook);
        }}
        onRelink={async () => {
          if (activeMenuBook) await onRelink(activeMenuBook);
        }}
        onToggleFinished={async () => {
          if (activeMenuBook) await onToggleFinished(activeMenuBook);
        }}
        onResetProgress={async () => {
          if (activeMenuBook) await onResetProgress(activeMenuBook);
        }}
        onRemove={async () => {
          if (activeMenuBook) await onRemove(activeMenuBook);
        }}
      />
      <BookDetailSheet
        book={detailBook}
        onClose={onCloseDetail}
        onOpenBook={onOpenBook}
        onOpenBookAtLocation={onOpenBookAtLocation}
        onLoadBookJourney={onLoadBookJourney}
        onEditMetadata={onEditMetadata}
        onManageGroups={onManageGroups}
        onDownload={async () => {
          if (detailBook) await onDownload(detailBook);
        }}
        onRelink={async () => {
          if (detailBook) await onRelink(detailBook);
        }}
        onToggleFinished={async () => {
          if (detailBook) await onToggleFinished(detailBook);
        }}
        onResetProgress={async () => {
          if (detailBook) await onResetProgress(detailBook);
        }}
        onRemove={async () => {
          if (detailBook) await onRemove(detailBook);
        }}
      />
      <BookMetadataDialog
        book={editBook}
        onClose={onCloseEdit}
        onSave={async (patch) => {
          if (editBook) await onSaveMetadata(editBook, patch);
        }}
      />
      <GroupManagerDialog
        open={groupDialogOpen}
        groups={groups}
        selectedIds={groupTargetIds}
        onClose={onCloseGroups}
        onCreateGroup={onCreateGroup}
        onDeleteGroup={onDeleteGroup}
        onAssignGroup={onAssignGroup}
      />
    </>
  );
}
