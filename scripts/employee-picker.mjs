// Keep the checkbox picker logic small and framework-free so multi-selection
// and its visible count can be tested without loading the page controller.
/* Return the values of checked employee controls, omitting unchecked controls
   and empty values. The clock controller passes the live checkbox collection
   here immediately before validation and shift creation. */
export function selectedEmployeeIds(employeeInputs) {
  return Array.from(employeeInputs || [], input => input?.checked ? input.value : '').filter(Boolean);
}

/* Turn a possibly invalid count into the stable label announced beside the
   details summary. Flooring and clamping make this display safe for callers
   that receive non-integer or negative values; the picker currently passes the
   checked-input count from its change handler. */
export function employeeSelectionLabel(count) {
  const selectedCount = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0;
  return `${selectedCount} selected`;
}
