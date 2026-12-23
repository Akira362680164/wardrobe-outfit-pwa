export interface PromptTemplate {
  id: string;
  label: string;
  description: string;
  prompt: string;
}

export const COMMON_PROMPTS: PromptTemplate[] = [
  {
    id: 'intake',
    label: '录入新衣服',
    description: '发送照片或订单截图，自动识别并拆件入库',
    prompt: '帮我识别这张照片里的衣服并录入衣橱，如果有多个单品请分开入库。',
  },
  {
    id: 'wishlist',
    label: '种草与买前评估',
    description: '附上商品链接或截图，输出搭配和撞款结论',
    prompt: '帮我评估这件想买的衣服（附上链接或截图），看看和我的衣橱搭不搭、有没有撞款，并记入种草列表。',
  },
  {
    id: 'today',
    label: '今天穿什么',
    description: '结合天气与日程生成主计划与备选方案',
    prompt: '结合今天天气和日程，帮我推荐今天的一套主计划和两套备选方案。',
  },
  {
    id: 'reassess',
    label: '重新评估种草',
    description: '衣橱变化后批量更新所有种草结论',
    prompt: '我的衣橱最近有更新，请重新评估一下种草列表里的所有单品并更新结论。',
  },
  {
    id: 'pair-item',
    label: '指定单品搭配',
    description: '围绕某件单品给出 2 套新搭配',
    prompt: '用「单品名称」帮我搭 2 套适合最近天气的穿搭。',
  },
];

export function buildPairWithItemPrompt(name: string, id: string): string {
  return `用「${name}」（ID: ${id}）帮我搭 2 套适合最近天气的穿搭。`;
}

export function buildPlanForDatePrompt(date: string): string {
  return `帮我安排 ${date} 的穿搭计划，结合当天天气和活动给出主计划和备选。`;
}
