import { time } from "@nomicfoundation/hardhat-network-helpers";

/** time.increaseTo, but a no-op if the chain is already at or past `target` (avoids reverting). */
export async function advanceTo(target: number): Promise<void> {
  const now = await time.latest();
  if (target > now) {
    await time.increaseTo(target);
  }
}
