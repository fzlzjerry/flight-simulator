import type { Dictionary } from './types';

export const ZH_WAVE2: Dictionary = {
  exact: {
    'Quick Fly': '快速开局', 'Quick start': '快速开局', 'Loadout & Mission': '挂载与任务', 'Multiplayer': '联机', 'Settings': '设置',
    'Mission briefing': '任务简报', 'Open tactical replay': '打开战术复盘', 'Search controls': '搜索操纵设置',
    'Search shortcuts': '搜索快捷键', 'Search bindings': '搜索键位', 'Search key bindings': '搜索键位',
    'Search actions or bindings': '搜索动作或键位', 'All categories': '全部类别', 'Category': '类别', 'All modes': '全部模式',
    'No matching actions. Try another search, category or mode.': '没有匹配的动作。请更换搜索词、类别或模式。',
    'Flight display': '飞行显示', 'High contrast HUD': '高对比度 HUD', 'Hide duplicate 2D cockpit displays': '隐藏重复的二维座舱显示器',
    'Full Real sensitivity': '全真实模式鼠标灵敏度', 'Full Real invert Y': '全真实模式反转 Y 轴',
    'Mouse Aim sensitivity': '鼠标瞄准灵敏度', 'Mouse Aim: invert Y': '鼠标瞄准：反转 Y 轴',
    'Full Real stick sensitivity': '全真实模式摇杆灵敏度', 'Full Real: invert Y': '全真实模式：反转 Y 轴',
    'Live axis calibration': '实时轴校准', 'Move each control to compare its input with the calibrated output.': '移动各操纵装置，对照原始输入与校准输出。',
    'Input': '输入', 'Output': '输出', 'No signal': '无信号',
    'Axis monitor': '轴输入监视器', 'Duplicate axes': '重复绑定的轴', 'Sensitivity': '灵敏度', 'Expo': '曲线指数',
    'Environment shadows': '环境阴影', 'Soft particles': '软粒子', 'Local dynamic lights': '局部动态光源',
    'Auto adjusts resolution when GPU-limited. Contrast-adaptive sharpening works with or without bloom.':
      '显卡成为瓶颈时自动调整分辨率。无论是否开启泛光，均可使用对比度自适应锐化。',
    'TGP/EO': 'TGP/EO 光电页', 'TGP / EO': 'TGP / EO 光电页', 'Electro-optical page': '光电页',
    'GROUND EO': '对地光电页', 'EO / GROUND OBSERVATION': '光电 / 对地观测', 'No observation': '无观测记录',
    'OBJECT': '对象', 'IDENTITY': '身份', 'BRIEFING': '任务简报', 'EO': '光电',
    'Airfield strike': '机场打击', 'Northfield · facility challenge': '北场 · 设施挑战',
    'Complete the Northfield facility checklist. Only the hangar, tank and radar objects at this fictional field count.':
      '完成北场设施清单。仅计入这座虚构机场的机库、储罐与雷达。',
    'BUSY': '占用中', 'Host reconnect grace': '房主重连宽限期', 'Waiting for host to reconnect': '等待房主重连',
    'Balance teams with AI': '按双方总席位分配电脑玩家', 'Copy invitation': '复制邀请', 'Room invitation': '房间邀请',
    'Invitation copied.': '邀请已复制。', 'Copy the selected invitation.': '请复制已选中的邀请。',
    'Join a room': '加入房间', 'Host a room': '创建房间', 'Join server address': '要加入的服务器地址', 'Host server address': '建房服务器地址',
    'Room rules': '房间规则', 'Start next co-op round': '开始下一轮合作任务', 'Looking for rooms…': '正在查找房间…',
    'No open rooms on this server.': '此服务器暂无开放房间。',
    'Cannot list rooms. Check the server address, or join with a room code.': '无法获取房间列表。请检查服务器地址，或输入房间码加入。',
    'Previous event': '上一个事件', 'Next event': '下一个事件', 'Event type': '事件类型', 'All event types': '所有事件类型', 'North-up replay map': '正北朝上的复盘地图',
    'Recorded ruins': '已记录的废墟',
    'No recorded events at this time.': '此时没有已记录的事件。', 'No replay available': '暂无可用复盘',
    'POST-ENCOUNTER TRUTH: all recorded locations and outcomes. Hidden information was not available during flight.':
      '战后全貌：显示所有已记录的位置与结果。飞行中无法获取其中的隐藏信息。',
    'Avionics': '航电系统', 'AVIONICS DEGRADED': '航电性能下降', 'AVIONICS FAILURE': '航电故障', 'RADAR DAMAGED': '雷达受损',
    'AIRFRAME FIRE': '机体起火', 'AVIONICS FIRE': '航电舱起火', 'AVIONICS OUT': '航电系统失效',
    'Fire zone': '起火分区', 'Extinguish selected zone': '扑灭所选分区火情', 'STOVL deck-relative drift': 'STOVL 相对甲板漂移',
    'Engaged.': '正在交战。', 'Splash.': '目标已击落。', 'Winchester.': '弹药耗尽。', 'Hostile contact.': '发现敌方目标。', 'Roger.': '收到。',
  },
  patterns: [
    [/^NORTHFIELD FACILITIES (\d+) \/ (\d+)$/, '北场设施 $1 / $2'],
    [/^(\d+) AI balance the teams$/, '按双方总席位分配 $1 名电脑玩家'],
    [/^(\d+) actions?$/, '$1 个动作'],
    [/^(.+), gamepad button$/, (m, tr) => `${tr(m[1])}，手柄按键`],
    [/^(.+), key (\d+): (.+)$/, (m, tr) => `${tr(m[1])}，键位 ${m[2]}：${m[3]}`],
    [/^Shared axes: (.+)\. Assign separate axes if these controls should move independently\.$/, (m, tr) =>
      `共用轴：${m[1].split('; ').map((s) => s.replace(/^(.+) \/ (.+) \(axis (\d+)\)$/, (_, a: string, b: string, n: string) => `${tr(a)} / ${tr(b)}（轴 ${n}）`)).join('；')}。如需独立操纵，请分配不同的轴。`],
    [/^AI (.+) (\d+)$/, '电脑僚机 $1 $2'],
    [/^DECK ([−+\d.-]+) (m|ft) · FWD ([−+\d.-]+) · RIGHT ([−+\d.-]+) (m\/s|kt)$/, '距甲板 $1 $2 · 前向 $3 · 右向 $4 $5'],
  ],
};
