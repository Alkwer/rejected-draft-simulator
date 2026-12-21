// @ts-check
const TARGET_PROFILES = {
  duct_taped_banana: {
    id: "duct_taped_banana",
    label: "Duct-Taped Banana",
    strategy: "Bleed pressure, Leap uptime, sustain, accuracy and banana-status cleanup.",
    statWeights: {
      bleedChance: 10,
      leapChance: 8,
      accuracy: 7,
      maxHp: 5,
      regen: 4,
      lifesteal: 4,
      remedy: 3,
      armor: 2,
    },
    minimums: {
      bleedChance: 10,
      leapChance: 5,
      accuracy: 50,
      maxHpRatio: 6,
    },
    tags: ["bleed", "leap", "sustain", "accuracy", "anti_banana"],
  },
  rose_window: {
    id: "rose_window",
    label: "Rose Window",
    strategy: "Freeze control, armor/regen breaking, Remedy or Opacity handling and sustain.",
    statWeights: {
      freezeChance: 10,
      armorPen: 9,
      attack: 6,
      execute: 5,
      remedy: 4,
      maxHp: 4,
      regen: 4,
      lifesteal: 3,
      accuracy: 2,
    },
    minimums: {
      freezeChance: 10,
      armorPenRatio: 0.6,
      maxHpRatio: 5,
    },
    tags: ["freeze", "armor_pen", "regen_break", "remedy_opacity", "sustain"],
  },
  mobius_strip: {
    id: "mobius_strip",
    label: "Mobius Strip",
    strategy: "Burn scaling, anti-burn sustain, Remedy and enough Leap/defense to survive setup.",
    statWeights: {
      burnChance: 10,
      burnDamage: 10,
      remedy: 6,
      maxHp: 5,
      regen: 5,
      lifesteal: 4,
      leapChance: 4,
      armor: 3,
    },
    minimums: {
      burnChance: 10,
      burnDamage: 100,
      remedy: 10,
      maxHpRatio: 8,
    },
    tags: ["burn", "anti_burn", "remedy", "leap", "sustain"],
  },
  transcendent_paragon: {
    id: "transcendent_paragon",
    label: "Transcendent Paragon",
    strategy: "Armor penetration, execute, raw damage and sustain against armor/regen pressure.",
    statWeights: {
      armorPen: 10,
      execute: 8,
      attack: 6,
      maxHp: 5,
      regen: 4,
      lifesteal: 4,
      blockChance: 3,
      dodge: 2,
    },
    minimums: {
      armorPenRatio: 0.7,
      execute: 5,
      maxHpRatio: 6,
    },
    tags: ["armor_pen", "execute", "damage", "sustain", "regen_break"],
  },
};

// These countermeasures follow the stats in the selected catalog revision.
export function catalogCountermeasures(sketch) {
  const stats = sketch.stats ?? {};
  const rules = [
    ["armor", "Armor penetration", "Compare penetration with the target's armor before adding more direct attack."],
    ["regen", "Sustained damage", "Compare damage per second with healing and check timeout probability."],
    ["thornsChance", "Survival after hits", "Check reflected damage in the trace before adding extra hits."],
    ["opacity", "Direct damage", "Compare a direct-damage build when the enemy prevents status application."],
    ["remedy", "Status application rate", "Check how many stacks survive cleansing before relying on damage over time."],
    ["dodge", "Accuracy", "Check the miss rate and compare accuracy rewards against this opponent."],
  ];
  return rules.filter(([stat]) => Number(stats[stat]) > 0)
    .map(([stat, counter, advice]) => ({ stat, value: stats[stat], counter, advice }));
}

const DEFAULT_PROFILE = {
  id: "default",
  label: "Generic Target",
  strategy: "Raw damage, survivability and target-specific status counters.",
  statWeights: {
    attack: 6,
    armorPen: 5,
    maxHp: 5,
    regen: 3,
    lifesteal: 3,
    accuracy: 2,
  },
  minimums: {
    maxHpRatio: 5,
  },
  tags: ["damage", "sustain"],
};

export function targetProfile(target, id = target.id) {
  if (Object.hasOwn(TARGET_PROFILES, id)) return TARGET_PROFILES[id];
  // Older reports can have just the display name. Match only the full catalog label.
  if (!id) {
    const profile = Object.values(TARGET_PROFILES).find((entry) => entry.label === target.name);
    if (profile) return profile;
  }
  if (target.stats && Number(target.stats.armor ?? 0) === 0) {
    const { armorPen, ...statWeights } = DEFAULT_PROFILE.statWeights;
    return { ...DEFAULT_PROFILE, statWeights };
  }
  return DEFAULT_PROFILE;
}
