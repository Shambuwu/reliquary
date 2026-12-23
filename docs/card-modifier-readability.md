# Combat card modifier readability (0.10.88)

The card reader requested inherited computed `Amount` and `Status` properties
from concrete modifier objects. With Scry wrappers that expose stored fields but
cannot resolve those getters, `toCardData` catches the read failure and returns
null. `readPileState` correctly notices that the materialized pile is shorter
than its known count. `buildHeadlessLiveState` then reports `The draw pile is not
completely readable.` This is a reader-access defect, not evidence that a card
with modifiers should be excluded from the engine projection.

The fix reads `_amount` for enchantments and afflictions, and `_status` for
enchantments. Afflictions do not have an enchantment status and are never asked
for one. IDs, nonzero amounts, zero amounts and disabled enchantments remain in
the projection. The patch does not guess missing values or relax pile counts,
list-version fences, replay verification or engine state matching.

## Source evidence and limits

The repository's existing source mirror, Hexpion/Slay-the-spire-2 at
`64ed626b7ec9692bc54536b0123fc3cb580c28da`, defines:

- [EnchantmentModel](https://github.com/Hexpion/Slay-the-spire-2/blob/64ed626b7ec9692bc54536b0123fc3cb580c28da/Slay%20the%20Spire%202/src/Core/Models/EnchantmentModel.cs): `Amount` returns `_amount`; `Status` returns `_status`.
- [AfflictionModel](https://github.com/Hexpion/Slay-the-spire-2/blob/64ed626b7ec9692bc54536b0123fc3cb580c28da/Slay%20the%20Spire%202/src/Core/Models/AfflictionModel.cs): `Amount` returns `_amount`; there is no `Status` member.
- `Entities/Enchantments/EnchantmentStatus.cs`: Normal = 0, Disabled = 1.
- `Models/Enchantments/Sharp.cs`, `Corrupted.cs`, and `Models/Afflictions/Smog.cs`, `Hexed.cs`: concrete subclasses use those inherited members.

That mirror predates Tainted. The decompile at Flaaax/STS2-source commit
`838dbced3bf16b02201c549e485af8ba032b5f57` confirms the same base fields and
[Tainted : AfflictionModel](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Models/Afflictions/Tainted.cs).
[VitalSparkPower](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Models/Powers/VitalSparkPower.cs)
applies it to Skills and updates its amount. Therefore the regression uses a
Skill with an affliction and tests changing amounts, rather than treating
Tainted as a separate card type or enchantment.

These community decompiles establish field semantics, not an exact fingerprint
match to the user's installed game. The native inherited-getter limitation is
reproduced with a get()-only fixture, consistent with the existing relic/power
reader fixes. No live Windows Scry session was available to establish that this
is the only failure on the user's installation.

## Regression contract

`npm run scry:reader:selfcheck` executes actual `CardModel`, `toCardData`,
`readPileState` and `buildHeadlessLiveState`, through minimal native-wrapper
fixtures. Before the fix the enchanted Sharp fixture fails (`raw === null`).
The suite covers plain, Sharp, disabled Corrupted, Tainted, stacked Tainted,
Smog, Hexed and combined modifier shapes. It verifies exact IDs, amounts,
status and upgrade level in the engine projection, and rereads changing amounts.
Missing fields/identity, null or nonnumeric amounts, null slots and changing
list versions remain fail-closed; unaffected slots and known counts survive.
This tests the existing projection, not complete simulation of each modifier's
unique mechanics or every mutable property on the game card.

The standard reader self-check also runs replay/live-save regressions. Run
`npm run combat:selfcheck`, `npm run spirenet:selfcheck`, `npm run typecheck`
and `npm run build` before review. Package and lockfile are 0.10.88; the existing
version-derived installer template resolves to
`Reliquary-0.10.88-KZS-Edition-setup.exe` without a hard-coded metadata edit.

## Live follow-up

On the installed supported game profile, enable Combat Advisor and verify an
ordinary enchanted card, a disabled enchantment, and Infested Prism's Tainted
Skills across draw/hand/discard transitions and increasing Vital Spark stacks.
Confirm the engine reconstruction matches modifier identity, amount and status,
and that recommendations return only after all existing verification gates pass.
The Linux test environment cannot verify Windows native memory access, the
installed game fingerprint, in-game UI behavior or actual host reconstruction.
No installer, tag, release or merge is produced by this fix.
