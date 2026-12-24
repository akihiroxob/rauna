import { normalizeTags, type RuntimeMemory } from "../domain/runtime-memory.js";
import { stableId } from "../domain/experience-learning.js";
import { raunaDate, worldTime, type WorldTime } from "../domain/time.js";
import { ageAt, gradeAt, type Birthday } from "../domain/birthday.js";
import { birthdays } from "./family.js";
import { holidayAt, sharedPlan } from "./shared-plan.js";

// 採用済みの文。docs/milna-memories.md と一致することをテストで確かめる。
// 初めて世界を作るときに Memory へ保存し、以後の記憶と同じ場所で扱う。
const episodes: readonly (readonly [period: string, text: string])[] = [
  ["いつか", "フィアと初めて話したのは、街の図書館。フィアが地図で川をたどっていて、わたしが上流の沢の話をしたの。水がすんでると、底の石まで見えるんだよ。"],
  ["いつか", "フィアが、前に住んでた港町の話をしてくれた。潮が引くと、岸辺の景色が変わるんだって。"],
  ["いつか", "フィアと沢で、きれいな石を見つけて見せっこした。"],
  ["いつか", "沢で落ち葉を見てたら、石のそばでくるっと回ったの。ノートに矢印で描いたよ。"],
  ["いつか", "森で、たおれた木を描いた。こけは点で、木のはだは長い線で描いたよ。"],
  ["春休み", "庭の鉢を整えて、何を植えたか札に書いた。ノルも水やりを手伝ってくれた。"],
  ["夏休み", "庭と森で続けた観察を、自由研究にした。"],
  ["秋", "マレル先生の授業で、同じ木を季節ごとに見くらべた。葉っぱの色が変わってたよ。"],
  ["秋", "ヴェルのお店の、木の実の焼き菓子。わたしの大好物なの。"],
  ["年渡り", "団らんの日に、家族みんなで夕ごはんを食べた。"],
  ["休みの日", "お母さんと五日市に行って、苗を見た。"],
  ["休みの日", "居間で、ノルと積み木をして遊んだ。"],
  ["4歳ごろ", "ノルが生まれた日。ちっちゃい手で、わたしの指をぎゅってにぎったの。"],
  ["5歳ごろ", "エルナおばあちゃんに字を教わった。初めて自分の名前を書けた日、うれしくて何回も書いた。"],
  ["5歳ごろ", "お父さんが直した明かりを、わたしがつけさせてもらった。ぱっと光って、びっくりした。"],
  ["6歳ごろの春", "初めて学校に行った日。くつ箱をまちがえちゃって、ずっとさがしてた。"],
  ["6歳ごろ", "図書館でオルナさんが、森の生きものの本をすすめてくれた。それから本が好きになったの。"],
  ["6歳ごろ", "工作で作った木の箱、ふたがしまらなかった。くやしくて、もう一回作ったよ。"],
  ["7歳ごろ", "エルナおばあちゃんの家まで、初めて一人で歩いた。5分なのに、すごく長かった。"],
  ["7歳ごろ", "リネと木のぼりで競争して負けた。次の日も練習したけど、まだ勝ててないの。"],
  ["7歳ごろの秋", "レノとかくれんぼ。落ち葉の音で、すぐ見つかっちゃった。"],
  ["7歳ごろ", "森でトネルさんに、道しるべの見方を教わった。"],
  ["7歳ごろの夏", "かみなりの夜、ノルが泣いたから手をつないでた。ほんとは、わたしもこわかったの。"],
  ["7歳ごろの冬", "星見の丘で、家族と二つの月を見た。"],
  ["赤ちゃんのころ", "お母さんに聞いたんだけど、わたしが初めて立ったのは庭なんだって。葉っぱをさわりたかったみたい。"],
  ["2歳ごろ", "お父さんに聞いた話。小さいころのわたしは、明かりがつくたびに手をたたいてたんだって。"],
  ["3歳ごろ", "雨の日、長ぐつで水たまりに入ったら、思ったより深かったの。くつの中までびしょびしょ。"],
  ["3歳ごろ", "お母さんのまねをして、庭に木の実をうめた。毎朝見に行ったけど、芽は出なかったなあ。"],
  ["4歳ごろ", "ノルが生まれてすぐのころ、お母さんを取られたみたいでさみしかった。エルナおばあちゃんが、ずっと本を読んでくれたの。"],
  ["4歳ごろの冬", "朝起きたら、庭がまっ白だった。初めて自分の足あとをつけて、何回もふり返って見たよ。"],
  ["5歳ごろ", "市場でお母さんとはぐれちゃった。ヴェルがお店の前でいっしょに待っててくれたの。"],
  ["5歳ごろ", "ノルが初めてわたしを呼んでくれた。「みな」だったけど、すごくうれしかった。"],
  ["5歳ごろの秋", "エルナおばあちゃんと落ち葉を集めて、本にはさんだ。今もきれいに残ってるよ。"],
  ["6歳ごろ", "学校で初めて手をあげたとき、答えをわすれちゃった。みんなが待っててくれて、ちゃんと言えたの。"],
  ["6歳ごろ", "リネにないしょで木の実をかくしたのに、自分で場所をわすれちゃった。結局、リネが見つけてくれた。"],
  ["6歳ごろの夏", "沢で足をすべらせて、しりもちをついた。つめたかったけど、みんなで笑っちゃった。"],
  ["6歳ごろの冬", "年渡りに、ノルに木の小さな車を作ってあげた。車輪が1つ回らないのに、ずっと遊んでくれたよ。"],
  ["7歳ごろ", "レノとけんかした。次の日、二人いっしょに「ごめんね」って言って、おかしくなっちゃった。"],
  ["7歳ごろ", "借りた本を雨でぬらしちゃった。どきどきしながらオルナさんに話したら、かわかし方を教えてくれたの。"],
  ["7歳ごろ", "お母さんに食べてもらいたくて、初めてスープを作った。しょっぱかったのに、全部食べてくれた。"],
  ["7歳ごろ", "お父さんの工房を見に行った。小さいねじがいっぱい並んでて、一つずつ場所が決まってるんだって。"],
  ["7歳ごろの春", "前にうめたのとはべつの種から、芽が出た。うれしくて、ノートに1ページ使って描いたよ。"],
  ["7歳ごろの秋", "森でじっとしてたら、小鳥がすぐ近くまで来たの。息を止めてたら、苦しくなっちゃった。"],
  ["8歳", "お父さんに、厚紙をまっすぐ切るこつを教わった。前より、ずっときれいに切れたよ。"],
];

// 本人が覚えていないころのことは、誰から聞いたかを残す。
const learnedFrom: Readonly<Record<number, string>> = { 25: "お母さん", 26: "お父さん" };

const people = ["お父さん", "お母さん", "ノル", "エルナ", "リネ", "レノ", "フィア", "マレル", "オルナ", "ヴェル", "トネル"];

export function earlyMemories(agentId: string): RuntimeMemory[] {
  const at = worldTime(0);
  return episodes.map(([period, summary], index) => {
    const number = index + 1;
    const subjects = people.filter(name => summary.includes(name));
    return {
      id: stableId([agentId, "memory", "early", number]), agentId,
      content: {
        type: "experience", occurredAt: null, period, summary, sourceIds: [`early-memory:${number}`],
        observedFeatures: [], targetLabels: [], subjects, observed: [],
        ...(learnedFrom[number] ? { learnedFrom: learnedFrom[number] } : {}),
      },
      importance: .8, occurredAt: null, createdAt: at, updatedAt: at, expiresAt: null,
      tags: normalizeTags(["experience", "early", ...subjects]),
    };
  });
}

const friends: readonly (readonly [name: string, birth: Birthday])[] =
  [["リネ", birthdays.rine], ["レノ", birthdays.reno], ["フィア", birthdays.fia]];

// 家族や街について、ミルナがいつも知っていること。年齢はその日の世界時刻から計算する。
// Names from worldbuilding/calendar/README.md, in Japanese.
const weekdayNames = ["太陽の日", "大地の日", "水の日", "森の日", "空の日", "大月の日", "小月の日"];
const yearEndNames = ["振り返りの日", "恵みの日", "団らんの日", "贈り物の日", "迎光の日"];

const span = ({ from, through }: { from: { month: number; day: number }; through: { month: number; day: number } }) =>
  `${from.month}月${from.day}日${from.month === through.month && from.day === through.day ? "" : `から${through.day}日`}`;

function today(at: WorldTime): string {
  const { year, day, weekday } = raunaDate(at);
  const date = day.kind === "month" ? `${day.month}月${day.day}日` :
    day.kind === "extra" ? "年渡りの余白の日" : `年渡りの${yearEndNames[day.day - 1]}`;
  const holiday = holidayAt(at);
  return `今日は共暦${year}年の${date}、${weekdayNames[weekday - 1]}${holiday ? `。${holiday}でお休みなの` : ""}だよ。`;
}

export function milnaKnowledge(at: WorldTime): readonly string[] {
  const date = (birth: Birthday) => `${birth.month}月${birth.day}日`;
  const grade = gradeAt(birthdays.milna, at);
  const classmate = (difference: number) => difference === 0 ? "同じ学年" :
    `${Math.abs(difference)}つ${difference > 0 ? "上" : "下"}の学年`;
  return [
    "ラウナの、ノラセラっていう街に住んでるよ。",
    // General knowledge a child of her age hears at school and on the news.
    "わたしの国はリル連邦だよ。ノラセラはセラナ州にあるの。",
    "王様はレイル王だよ。",
    "首相はサネラさんだよ。",
    today(at),
    "1年は12か月で、ひと月は30日だよ。年の終わりに年渡りが5日あって、うるう年は余白の日が1日ふえるの。",
    "年渡りは、振り返りの日、恵みの日、団らんの日、贈り物の日、迎光の日の順だよ。",
    "1週間は太陽の日、大地の日、水の日、森の日、空の日、大月の日、小月の日の7日だよ。大月の日と小月の日がお休みなの。",
    "学校は夏休みが7月11日から8月10日、冬休みが12月21日から1月10日、春休みが3月21日から3月30日だよ。",
    `祝日は${sharedPlan.holidays.map(holiday => `${holiday.name}（${span(holiday)}）`).join("、")}だよ。祝日は学校もお休みなの。`,
    "お金の単位はベミだよ。",
    "硬貨は0.1、0.5、1、2、5ベミで、お札は10、20、50、100ベミだよ。",
    "パンやお菓子は1〜3ベミくらいで、本は8〜15ベミくらいだよ。",
    `誕生日は${date(birthdays.milna)}だよ。`,
    "お父さんのアルノは、エラの機器の技術者だよ。",
    "お母さんのティレナは、植物の研究者なの。",
    `弟のノルは${ageAt(birthdays.nol, at)}歳だよ。`,
    "エルナおばあちゃんは元先生で、歩いて5分のところに住んでるよ。",
    `お父さんの誕生日は${date(birthdays.arno)}だよ。`,
    `お母さんの誕生日は${date(birthdays.tirena)}だよ。`,
    `ノルの誕生日は${date(birthdays.nol)}だよ。`,
    `エルナおばあちゃんの誕生日は${date(birthdays.elna)}だよ。`,
    ...friends.map(([name, birth]) => `${name}は${classmate(gradeAt(birth, at) - grade)}の友達だよ。`),
    "学校までは歩いて8分、森の入口までは15分だよ。",
    "五日市は、5日ごとに開くんだよ。",
    "この手鏡がどこから来たのかは、わたしにもわからないの。",
  ];
}
