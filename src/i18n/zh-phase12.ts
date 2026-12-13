/**
 * 简体中文 — Phase 12: wheel brakes and drag chutes, the airfields, the ground war.
 */
import type { Dictionary } from './types';

type Tr = (s: string) => string;
type Fn = (m: RegExpExecArray, tr: Tr) => string;
const keys = (template: string): Fn => (m, tr) => template.replace(/\$(\d)/g, (_, i: string) => tr(m[Number(i)] ?? ''));

export const ZH_PHASE12: Dictionary = {
  exact: {
    // ---- drag chute ----
    'DRAG CHUTE': '减速伞',
    'DRAG CHUTE RELEASED': '减速伞已抛',
    'DRAG CHUTE ALREADY SPENT': '减速伞已用完',
    'NO DRAG CHUTE FITTED': '本机未配备减速伞',
    'DRAG CHUTE · ROLL OUT AT IDLE': '减速伞：接地滑跑时收油再放伞',
    'PARK BRK · STOP AT IDLE': '停机刹车：先收油停稳',
    'DRAG CHUTE TORN AWAY · OVERSPEED': '减速伞超速撕裂脱落',
    // ---- close air support ----
    'Close air support · stop the breakthrough': '近距空中支援 · 阻止突破',
    'Close air support': '近距空中支援',
    'stop the breakthrough': '阻止突破',
    'BREAKTHROUGH STOPPED': '突破已被阻止',
    'BATTERY SILENCED': '炮兵阵地已被压制',
    'THE COLUMN BROKE THROUGH': '敌军纵队已突破',
    'THE FRIENDLY LINE HAS BEEN DESTROYED': '友军阵地已被摧毁',
    'Close air support needs air-to-ground stores: Mavericks, guided or unguided bombs.': '近距空中支援需要对地武器：小牛导弹、制导或非制导炸弹。',
    // ---- the ground war's targets ----
    'Main battle tank': '主战坦克',
    'Infantry fighting vehicle': '步兵战车',
    'Armoured personnel carrier': '装甲运兵车',
    'Self-propelled howitzer': '自行榴弹炮',
    'Rocket launcher': '火箭炮',
    'Anti-aircraft gun': '高射炮',
    'Armoured truck': '装甲卡车',
    'Command bunker': '指挥掩体',
    'Shilka': '石勒喀',
  },
  patterns: [
    [/^A mechanised battalion pushes toward the front about 35 km ahead — tanks, BMPs and BTRs with a Shilka in the column — while a battery of 2S19 howitzers and Grad launchers fires from behind it under ZU-23 gun pits and an SA-15\. (.+?) A\/G mode, (.+?) picks the store, (.+?) the target\. A tank needs a direct hit or a Maverick; a near miss only stops a soft truck\. The battery is shelling the friendly line the column is driving at\. Destroy eight armoured vehicles and four of the guns before the column breaks through or the line is destroyed\.$/,
      keys('前方约 35 km 处，一个机械化营正向前线推进——纵队里有坦克、BMP 和 BTR，还有一辆石勒喀；后方一个由 2S19 自行榴弹炮和冰雹火箭炮组成的炮兵阵地正在开火，由 ZU-23 高炮阵地和一套 SA-15 掩护。$1 切换 A/G（对地）模式，$2 选择武器，$3 选择目标。坦克需要直接命中或小牛导弹；近失弹只能毁伤无装甲的卡车。敌炮兵正在炮击纵队要冲击的友军阵地。在敌军纵队突破或友军阵地被摧毁之前，摧毁八辆装甲车辆和四门火炮。')],
    [/^ARMOUR (\d+) \/ (\d+)$/, '装甲车辆 $1 / $2'],
    [/^GUNS (\d+) \/ (\d+)$/, '火炮 $1 / $2'],
    [/^FRIENDLY LOSSES (\d+) \/ (\d+)$/, '友军损失 $1 / $2'],
    [/^Friendly position (\d+)$/, '友军阵地 $1'],
    [/^Friendly truck (\d+)$/, '友军卡车 $1'],
    [/^Tank (\d+)$/, '坦克 $1'],
    [/^Supply truck (\d+)$/, '补给卡车 $1'],
    [/^Howitzer (\d+)$/, '榴弹炮 $1'],
    [/^Grad (\d+)$/, '冰雹火箭炮 $1'],
  ],
};
