import { getCreatorGoldenGooseBalance, type GoldenGooseBalance, type GoldenGooseD1 } from "../golden-goose-earnings";

export type EarningsStoreMode = "rtdb" | "d1";
export interface EarningsStore {
  getCreatorBalance(creatorId: string): Promise<GoldenGooseBalance>;
}
export interface EarningsStoreEnv {
  XORATV_EARNINGS_STORE?: string;
  XORATV_XSERIES_DB?: GoldenGooseD1;
}

/** D1 is prepared but deliberately not selected by default. */
export function createEarningsStore(env: EarningsStoreEnv, legacy: EarningsStore): EarningsStore {
  const mode = env.XORATV_EARNINGS_STORE === "d1" ? "d1" : "rtdb";
  if (mode === "rtdb") return legacy;
  if (!env.XORATV_XSERIES_DB) throw new Error("XORATV_EARNINGS_STORE=d1 requires XORATV_XSERIES_DB.");
  return {
    getCreatorBalance: (creatorId) => getCreatorGoldenGooseBalance(env.XORATV_XSERIES_DB!, creatorId),
  };
}
