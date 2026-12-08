export const PFX = "pilog.write.";
export const TOKEN_KEY = PFX + "ghToken";
export const CLOUD_TOKEN_KEY = PFX + "cloudToken";

export const GH_DEFAULT = {
  api: "https://api.github.com",
  owner: "Meredith2328",
  repo: "pilog",
  base: "pilog",
};

export const SITE = {
  origin: "https://meredith2328.github.io",
  index: "data/cards.json",
};

export const CATS = [
  "toy", "notes", "notes/agents", "notes/algo", "notes/ml", "notes/tools",
  "courses", "courses/cs61a", "courses/csapp", "courses/cs336", "reference", "migrated",
];

export const TAGS = [
  "项目", "大模型", "奇怪的东西", "Agent", "数据结构与算法", "机器学习", "工具",
  "CS61A", "CSAPP", "CS336", "翻译", "bugfix", "实验",
];

export const CALLOUTS = {
  note: "笔记", info: "信息", tip: "提示", important: "重要", success: "成功",
  question: "问题", warning: "警告", failure: "失败", danger: "危险", bug: "Bug",
  example: "例子", quote: "引用", abstract: "摘要", todo: "待办",
  debate: "核心分歧", position: "立场", verdict: "综合裁决", anchor: "实战锚点",
};

export const KNOWN_FM = [
  "title", "date", "tags", "preview", "preview_image", "feature", "pin",
  "highlight", "hidden", "order", "chapters_per_page", "draft", "view",
];

export const PIX = {
  dino: [
    "........########", ".......##.######", ".......#########", ".......#########",
    ".......#####....", ".......#######..", "#.....#####.....", "#....########...",
    "##..######.#....", "##########......", ".#########......", "..#######.......",
    "...##..##.......", "...#....#.......", "...##...##......",
  ],
  meta: [
    "##.#########", "##.#########", "............", "##.#######..", "##.#######..",
    "............", "##.#########", "##.#########", "............", "##.#####....",
  ],
  write: [
    "........##..", ".......####.", "......####..", ".....####...", "....####....",
    "...####.....", "..####......", ".###........", ".##.........", "#...........",
    "############",
  ],
  eye: [
    "....####....", "..##....##..", ".#...##...#.", "#...####...#", "#...####...#",
    ".#...##...#.", "..##....##..", "....####....",
  ],
  export: [
    ".....##.....", ".....##.....", ".....##.....", "..#..##..#..", "...#.##.#...",
    "....####....", ".....##.....", "#..........#", "#..........#", "############",
  ],
  img: [
    "............", ".##########.", ".#........#.", ".#..##....#.", ".#..##..#.#.",
    ".#.....##.#.", ".#..######.#", ".##########.", "............", "............",
  ],
};

export const PK_ROOT = "blogs/posts";
export const PK_SKIP = /^(assets|post-images|images?)$/;
export const SORTS = ["updated", "created", "title", "manual"];
export const VIEW_ORDER = ["meta", "write", "preview"];

export const IMG_DB = "pilog-write-assets";
export const IMG_STORE = "assets";

export const PREFS_DEFAULT = { cat: "toy", pv: "post", sort: "updated", filter: "all" };
export const SYNC_CFG_DEFAULT = {
  mode: "off",
  cloudUrl: "",
  ghRepo: "",
  ghBranch: "main",
  ghDir: "",
  pubEnabled: true,
  pubRepo: GH_DEFAULT.owner + "/" + GH_DEFAULT.repo,
  pubBase: GH_DEFAULT.base,
  auto: true,
};
