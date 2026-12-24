import { useState } from "react";
import { toast } from "sonner";

import { getActionErrorMessage } from "@/components/organisms/PlayersSheet/helpers";

/** Runs one action at a time and tells the DM when it fails. */
export function usePendingAction() {
  const [isPending, setIsPending] = useState(false);

  const run = async (action: () => Promise<unknown>, fallback: string): Promise<boolean> => {
    if (isPending) return false;
    setIsPending(true);
    try {
      await action();
      return true;
    } catch (error) {
      toast.error(getActionErrorMessage(error, fallback));
      return false;
    } finally {
      setIsPending(false);
    }
  };

  return { isPending, run };
}
