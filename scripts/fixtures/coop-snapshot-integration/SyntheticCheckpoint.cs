// Synthetic fixture only, generated from the same pinned field graph. No game code or assets.
using MegaCrit.Sts2.Core.Models;
using MegaCrit.Sts2.Core.Saves;
using MegaCrit.Sts2.Core.Saves.Runs;
using SyntheticCheckpoint;

namespace MegaCrit.Sts2.Core.Models { public sealed class ModelId { public string Category {get;set;}="NONE"; public string Entry {get;set;}="NONE"; } public class CardModel { public ModelId Id {get;set;}=new(); } }
namespace MegaCrit.Sts2.Core.Localization.DynamicVars {
public class DynamicVar { private decimal _baseValue; public DynamicVar(decimal val){_baseValue=val;} }
public class StringVar : DynamicVar { public string? StringValue {get;set;} public StringVar(string? value):base(0){StringValue=value;} }
public sealed class DerivedStringVar(string? value):StringVar(value) {}
public sealed class DerivedNumberVar(decimal value):DynamicVar(value) {}
}
namespace SyntheticCheckpoint {
public enum GameMode { E0=0, E1=1, E2=2, E3=3, E4=4 }
public enum PlatformType { E0=0, E1=1 }
public enum MapPointType { E0=0, E1=1, E2=2, E3=3, E4=4, E5=5, E6=6, E7=7, E8=8 }
public enum RoomType { E0=0, E1=1, E2=2, E3=3, E4=4, E5=5, E6=6, E7=7, E8=8 }
public enum RelicRarity { E0=0, E1=1, E2=2, E3=3, E4=4, E5=5, E6=6, E7=7 }
public enum PlayerRngType { E0=0, E1=1, E2=2, E3=3 }
public enum RunRngType { E0=0, E1=1, E2=2, E3=3, E4=4, E5=5, E6=6, E7=7, E8=8, E9=9, E10=10, E11=11 }
public enum RewardType { E0=0, E1=1, E2=2, E3=3, E4=4, E5=5, E6=6, E7=7 }
public enum CardCreationSource { E0=0, E1=1, E2=2, E3=3 }
public enum CardRarityOddsType { E0=0, E1=1, E2=2, E3=3, E4=4, E5=5, E6=6, E7=7 }
public enum BlitzMerchantEntryType { E0=0, E1=1, E2=2, E3=3, E4=4, E5=5, E6=6, E7=7, E8=8, E9=9, E10=10, E11=11, E12=12, E13=13, E14=14, E15=15, E16=16, E17=17, E18=18, E19=19 }
public class SerializableActModel {
public ModelId Id { get; set; } = null!;
public SerializableRoomSet SerializableRooms { get; set; } = new();
public SerializableActMap SavedMap { get; set; } = null!;
}
public class SerializableRoomSet {
public List<ModelId> EventIds { get; set; } = new();
public int EventsVisited { get; set; } = 0;
public List<ModelId> NormalEncounterIds { get; set; } = new();
public int NormalEncountersVisited { get; set; } = 0;
public List<ModelId> EliteEncounterIds { get; set; } = new();
public int EliteEncountersVisited { get; set; } = 0;
public int BossEncountersVisited { get; set; } = 0;
public ModelId BossId { get; set; } = null!;
public ModelId SecondBossId { get; set; } = null!;
public ModelId AncientId { get; set; } = null!;
}
public class SerializableActMap {
public List<SerializableMapPoint> Points { get; set; } = new();
public SerializableMapPoint BossPoint { get; set; } = new();
public SerializableMapPoint SecondBossPoint { get; set; } = null!;
public SerializableMapPoint StartingPoint { get; set; } = new();
public List<MapCoord> StartMapPointCoords { get; set; } = null!;
public int GridWidth { get; set; } = 0;
public int GridHeight { get; set; } = 0;
}
public class SerializableMapPoint {
public MapCoord Coord { get; set; } = default;
public MapPointType PointType { get; set; } = MapPointType.E0;
public bool CanBeModified { get; set; } = false;
public List<MapCoord> ChildCoords { get; set; } = null!;
}
public struct MapCoord {
public int col;
public int row;
}
public class SerializableModifier {
public ModelId Id { get; set; } = null!;
public SavedProperties Props { get; set; } = null!;
}
public class SavedProperties {
public List<SavedProperties.SavedProperty<int>> ints = null!;
public List<SavedProperties.SavedProperty<bool>> bools = null!;
public List<SavedProperties.SavedProperty<string>> strings = null!;
public List<SavedProperties.SavedProperty<int[]>> intArrays = null!;
public List<SavedProperties.SavedProperty<ModelId>> modelIds = null!;
public List<SavedProperties.SavedProperty<SerializableCard>> cards = null!;
public List<SavedProperties.SavedProperty<SerializableCard[]>> cardArrays = null!;
public class SavedProperty<T> { public string name = "fixture"; public T value = default!; }
}
public class SerializableCard {
public ModelId Id { get; set; } = null!;
public int CurrentUpgradeLevel { get; set; } = 0;
public SerializableEnchantment Enchantment { get; set; } = null!;
public SavedProperties Props { get; set; } = null!;
public int? FloorAddedToDeck { get; set; } = null;
}
public class SerializableEnchantment {
public ModelId Id { get; set; } = null!;
public int Amount { get; set; } = 0;
public SavedProperties Props { get; set; } = null!;
}
public class SerializableRoom {
public RoomType RoomType { get; set; } = RoomType.E0;
public ModelId EncounterId { get; set; } = null!;
public ModelId EventId { get; set; } = null!;
public bool IsPreFinished { get; set; } = false;
public float GoldProportion { get; set; } = 0;
public Dictionary<ulong, List<SerializableReward>> ExtraRewards { get; set; } = new();
public ModelId ParentEventId { get; set; } = null!;
public bool ShouldResumeParentEvent { get; set; } = false;
public Dictionary<string, string> EncounterState { get; set; } = new();
}
public class SerializableReward {
public RewardType RewardType { get; set; } = RewardType.E0;
public ModelId PredeterminedModelId { get; set; } = new();
public SerializableCard SpecialCard { get; set; } = null!;
public int GoldAmount { get; set; } = 0;
public bool WasGoldStolenBack { get; set; } = false;
public CardCreationSource Source { get; set; } = CardCreationSource.E0;
public CardRarityOddsType RarityOdds { get; set; } = CardRarityOddsType.E0;
public List<ModelId> CardPoolIds { get; set; } = new();
public int OptionCount { get; set; } = 0;
public ModelId CustomDescriptionEncounterSourceId { get; set; } = new();
}
public class SerializableRunOddsSet {
public float UnknownMapPointMonsterOddsValue { get; set; } = 0;
public float UnknownMapPointEliteOddsValue { get; set; } = 0;
public float UnknownMapPointTreasureOddsValue { get; set; } = 0;
public float UnknownMapPointShopOddsValue { get; set; } = 0;
}
public class SerializableRelicGrabBag {
public Dictionary<RelicRarity, List<ModelId>> RelicIdLists { get; set; } = new();
}
public class SerializableRelic {
public ModelId Id { get; set; } = null!;
public SavedProperties Props { get; set; } = null!;
public int? FloorAddedToDeck { get; set; } = null;
}
public class SerializablePotion {
public ModelId Id { get; set; } = null!;
public int SlotIndex { get; set; } = 0;
}
public class SerializablePlayerRngSet {
public ulong Seed { get; set; } = 0;
public Dictionary<PlayerRngType, SerializableRng> Rngs { get; set; } = new();
}
public class SerializableRng {
public int counter;
public ulong state0;
public ulong state1;
public ulong state2;
public ulong state3;
}
public class SerializablePlayerOddsSet {
public float CardRarityOddsValue { get; set; } = 0;
public float PotionRewardOddsValue { get; set; } = 0;
}
public class SerializableExtraPlayerFields {
public int CardShopRemovalsUsed { get; set; } = 0;
public int WongoPoints { get; set; } = 0;
public bool CccomboBadgeUnlocked { get; set; } = false;
public int DamageDealt { get; set; } = 0;
public int DebuffsApplied { get; set; } = 0;
public bool IsPlayingRotatingCharacter { get; set; } = false;
}
public class SerializableUnlockState {
public List<string> UnlockedEpochs { get; set; } = new();
public List<ModelId> EncountersSeen { get; set; } = new();
public int NumberOfRuns { get; set; } = 0;
public int? WongoPoints { get; set; } = null;
}
public class SerializableRunRngSet {
public string Seed { get; set; } = null!;
public Dictionary<RunRngType, SerializableRng> Rngs { get; set; } = new();
}
public class MapPointHistoryEntry {
public MapPointType MapPointType { get; set; } = MapPointType.E0;
public List<MapPointRoomHistoryEntry> Rooms { get; set; } = new();
public List<PlayerMapPointHistoryEntry> PlayerStats { get; set; } = new();
}
public class MapPointRoomHistoryEntry {
public RoomType RoomType { get; set; } = RoomType.E0;
public ModelId ModelId { get; set; } = null!;
public List<ModelId> MonsterIds { get; set; } = new();
public int TurnsTaken { get; set; } = 0;
}
public class PlayerMapPointHistoryEntry {
public ulong PlayerId { get; set; } = 0;
public int GoldGained { get; set; } = 0;
public int GoldSpent { get; set; } = 0;
public int GoldLost { get; set; } = 0;
public int GoldStolen { get; set; } = 0;
public int StolenLoot { get; set; } = 0;
public int CurrentGold { get; set; } = 0;
public int CurrentHp { get; set; } = 0;
public int MaxHp { get; set; } = 0;
public int DamageTaken { get; set; } = 0;
public int HpHealed { get; set; } = 0;
public int MaxHpLost { get; set; } = 0;
public int MaxHpGained { get; set; } = 0;
public List<AncientChoiceHistoryEntry> AncientChoices { get; set; } = new();
public List<SerializableCard> CardsGained { get; set; } = new();
public List<CardChoiceHistoryEntry> CardChoices { get; set; } = new();
public List<ModelChoiceHistoryEntry> RelicChoices { get; set; } = new();
public List<ModelChoiceHistoryEntry> PotionChoices { get; set; } = new();
public List<BlitzMerchantHistoryEntry> BlitzMerchantChoices { get; set; } = new();
public List<ModelId> PotionDiscarded { get; set; } = new();
public List<ModelId> PotionUsed { get; set; } = new();
public List<SerializableCard> CardsRemoved { get; set; } = new();
public List<ModelId> RelicsRemoved { get; set; } = new();
public List<CardEnchantmentHistoryEntry> CardsEnchanted { get; set; } = new();
public List<CardTransformationHistoryEntry> CardsTransformed { get; set; } = new();
public List<ModelId> UpgradedCards { get; set; } = new();
public List<ModelId> DowngradedCards { get; set; } = new();
public List<EventOptionHistoryEntry> EventChoices { get; set; } = new();
public List<string> RestSiteChoices { get; set; } = new();
public List<ModelId> BoughtRelics { get; set; } = new();
public List<ModelId> BoughtPotions { get; set; } = new();
public List<ModelId> BoughtColorless { get; set; } = new();
public List<ModelId> CompletedQuests { get; set; } = new();
public bool IsAffectedByFurCoat { get; set; } = false;
}
public class AncientChoiceHistoryEntry {
public LocString Title { get; set; } = new();
public bool WasChosen { get; set; } = false;
public string TextKey => Title.LocEntryKey.Split(".")[^2];
}
public class LocString(string locTable="fixture",string locEntryKey="fixture") {
public string LocTable => locTable;
public string LocEntryKey => locEntryKey;
}
public class CardChoiceHistoryEntry {
public SerializableCard Card { get; set; } = new();
public bool wasPicked = false;
}
public class ModelChoiceHistoryEntry {
public ModelId choice = new();
public bool wasPicked = false;
}
public class BlitzMerchantHistoryEntry {
public BlitzMerchantEntryType Type { get; set; } = BlitzMerchantEntryType.E0;
public bool wasPicked = false;
public ModelId modelId = null!;
}
public class CardEnchantmentHistoryEntry {
public SerializableCard Card { get; set; } = new();
public ModelId Enchantment { get; set; } = new();
}
public class CardTransformationHistoryEntry {
public SerializableCard OriginalCard { get; set; } = new();
public SerializableCard FinalCard { get; set; } = new();
}
public struct EventOptionHistoryEntry {
public LocString Title { get; set; }
public Dictionary<string, object>? Variables { get; set; }
}
public class SerializableExtraRunFields {
public bool StartedWithNeow { get; set; } = false;
public int TestSubjectKills { get; set; } = 0;
public bool FreedRepy { get; set; } = false;
public bool UsedDebugCommand { get; set; } = false;
}
}
namespace MegaCrit.Sts2.Core.Saves {
public class SerializableRun {
public int SchemaVersion { get; set; } = 0;
public List<SerializableActModel> Acts { get; set; } = new();
public List<SerializableModifier> Modifiers { get; set; } = new();
public DateTimeOffset? DailyTime { get; set; } = null;
public int CurrentActIndex { get; set; } = 0;
public List<ModelId> EventsSeen { get; set; } = new();
public SerializableRoom PreFinishedRoom { get; set; } = null!;
public SerializableRunOddsSet SerializableOdds { get; set; } = new();
public SerializableRelicGrabBag SerializableSharedRelicGrabBag { get; set; } = new();
public List<SerializablePlayer> Players { get; set; } = new();
public SerializableRunRngSet SerializableRng { get; set; } = new();
public List<MapCoord> VisitedMapCoords { get; set; } = new();
public List<List<MapPointHistoryEntry>> MapPointHistory { get; set; } = new();
public long SaveTime { get; set; } = 0;
public long StartTime { get; set; } = 0;
public long RunTime { get; set; } = 0;
public long WinTime { get; set; } = 0;
public int Ascension { get; set; } = 0;
public int NumReloads { get; set; } = 0;
public PlatformType PlatformType { get; set; } = PlatformType.E0;
public object MapDrawings { get; set; } = null!;
public SerializableExtraRunFields ExtraFields { get; set; } = new();
public GameMode GameMode { get; set; } = GameMode.E0;
public bool IsCustomGame { get; set; } = false;
}
}
namespace MegaCrit.Sts2.Core.Saves.Runs {
public class SerializablePlayer {
public ModelId CharacterId { get; set; } = null!;
public int CurrentHp { get; set; } = 0;
public int MaxHp { get; set; } = 0;
public int MaxEnergy { get; set; } = 0;
public int MaxPotionSlotCount { get; set; } = 0;
public int Gold { get; set; } = 0;
public int BaseOrbSlotCount { get; set; } = 0;
public ulong NetId { get; set; } = 0;
public List<SerializableCard> Deck { get; set; } = new();
public List<SerializableRelic> Relics { get; set; } = new();
public List<SerializablePotion> Potions { get; set; } = new();
public SerializablePlayerRngSet Rng { get; set; } = new();
public SerializablePlayerOddsSet Odds { get; set; } = new();
public SerializableRelicGrabBag RelicGrabBag { get; set; } = new();
public SerializableExtraPlayerFields ExtraFields { get; set; } = new();
public SerializableUnlockState UnlockState { get; set; } = new();
public List<ModelId> DiscoveredCards { get; set; } = new();
public List<ModelId> DiscoveredEnemies { get; set; } = new();
public List<string> DiscoveredEpochs { get; set; } = new();
public List<ModelId> DiscoveredPotions { get; set; } = new();
public List<ModelId> DiscoveredRelics { get; set; } = new();
}
}
