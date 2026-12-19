// Confirmed by the user on 2026-12-19. All foods are described in
// worldbuilding/daily-life/README.md. The home lunch and dinner variants
// combine those existing dishes; names of crops and original dishes are unset.
export type MealMenus = Readonly<Record<string, readonly (readonly string[])[]>>;

export const mealMenus: MealMenus = {
  breakfast: [
    ["パン"],
    ["パン", "果実の瓶詰め"],
  ],
  schoolLunch: [
    ["パン", "豆と根菜のスープ", "肉のおかず"],
  ],
  homeLunch: [
    ["パン", "豆と根菜のスープ"],
    ["パン", "肉と庭の野菜のスープ"],
    ["パン", "根菜と乾燥豆のスープ"],
  ],
  snack: [
    ["木の実の焼き菓子"],
  ],
  dinner: [
    ["肉と庭の野菜のスープ", "パン"],
    ["根菜と乾燥豆のスープ", "パン"],
  ],
};
