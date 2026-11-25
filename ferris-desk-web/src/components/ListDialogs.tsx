/**
 * Confirmation for the list's bulk delete.
 *
 * The dialog is a native `<dialog>` with a real title and two named buttons;
 * the page owns the open state through `view.bulk_confirm`. Nothing is deleted
 * here: confirming dispatches `ConfirmBulk`, and the adapter runs the deletes
 * one at a time.
 */

import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";

export interface BulkDeleteDialogProps {
  open: boolean;
  count: number;
  onCancel: () => void;
  onConfirm: () => void;
}

export function BulkDeleteDialog(props: BulkDeleteDialogProps) {
  const noun = () => (props.count === 1 ? "document" : "documents");
  return (
    <Dialog
      open={props.open}
      title={`Delete ${props.count} ${noun()}?`}
      description="The delete runs one document at a time. The ones that fail stay selected."
      onClose={props.onCancel}
      footer={
        <>
          <Button variant="outline" onClick={props.onCancel}>
            Cancel
          </Button>
          <Button variant="destructive" onClick={props.onConfirm}>
            Delete
          </Button>
        </>
      }
    >
      <p>
        This removes the selected documents from the server. A partial failure
        keeps the failed names selected so the delete can be retried.
      </p>
    </Dialog>
  );
}
