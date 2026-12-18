
/**
 * The list's destructive confirmation.
 *
 * Deleting is irreversible, and a menu row reached quickly is not consent, so
 * the bulk action always asks first. The dialog owns no state: the page opens
 * it from `view.bulk_confirm`, cancelling dispatches `CancelBulk`, and
 * confirming dispatches `ConfirmBulk`. The adapter then sends one
 * `POST /api/data/bulk-delete/{doctype}` for the whole batch and reports the
 * per-document result through `BulkProgressed`/`BulkFinished`.
 */

import { tOr } from "@/app/text";
import { Button } from "@/components/ui/button";
import { AppDialog as Dialog } from "@/components/ui/dialog";

export interface BulkDeleteDialogProps {
  open: boolean;
  count: number;
  onCancel: () => void;
  onConfirm: () => void;
}

export function BulkDeleteDialog(props: BulkDeleteDialogProps) {
  const title = () =>
    props.count === 1
      ? tOr("views.list.delete_title_one", "Delete {count} document", [
          ["count", String(props.count)],
        ])
      : tOr("views.list.delete_title_many", "Delete {count} documents", [
          ["count", String(props.count)],
        ]);

  return (
    <Dialog
      open={props.open}
      title={title()}
      description={tOr(
        "views.list.delete_warning",
        "This action cannot be undone. The selected documents of this doctype will be deleted.",
      )}
      onClose={props.onCancel}
      footer={
        <>
          <Button variant="outline" onClick={props.onCancel}>
            {tOr("common.cancel", "Cancel")}
          </Button>
          <Button variant="destructive" onClick={props.onConfirm}>
            {tOr("views.common.delete", "Delete")}
          </Button>
        </>
      }
    >
      <p class="text-sm text-muted-foreground">
        {tOr(
          "views.list.delete_partial",
          "If any cannot be deleted — because you lack permission, or another change blocks it — it will stay selected so you can retry.",
        )}
      </p>
    </Dialog>
  );
}
