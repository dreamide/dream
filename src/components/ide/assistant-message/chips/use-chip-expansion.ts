import { useEffect, useState } from "react";

// Expand on a new request. Clearing that request leaves the user's choice intact.
export const useChipExpansion = (defaultExpanded: boolean) => {
  const [expanded, setExpanded] = useState(defaultExpanded);
  useEffect(() => {
    if (defaultExpanded) setExpanded(true);
  }, [defaultExpanded]);
  return [expanded, setExpanded] as const;
};
