import {createHash} from 'node:crypto'

// Public revision fingerprints only. No user catalog, origin, pricing or credentials.
// Two single-output revisions with three size tiers and one restricted to the 2K tier.
// A revision also needs account-level text+image input, image output and a matching POST route.
const tiers=new Map([
  [
    "a0b33f09330b955e3595d565dd8b7a86b2cb54eb2e2f5f895ca23807444800ea",
    "flex"
  ],
  [
    "6545218d596d19e9975e47e3a91406de4c91dee423a7e7a428e39f7b2e6975b9",
    "flex"
  ],
  [
    "16fc52fc1871970fbf37c30b7bb2a56c5c22dcf5317d2cac2afd16560d5c99a1",
    "fixed"
  ]
])
export const revisionTier=id=>tiers.get(createHash('sha256').update(id).digest('hex'))
