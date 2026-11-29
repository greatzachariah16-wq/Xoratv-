// Keep legacy slot numbers stable: former Sources 3, 4 and 5 remain slots 2, 3 and 4.
// Null entries retire Sources 1 and 2 without renumbering the working providers.
export const XSERIES_PROVIDER_SLOT_ORDER = [null, null, "twoembed", "cinesrc", "bingeapi"] as const;
