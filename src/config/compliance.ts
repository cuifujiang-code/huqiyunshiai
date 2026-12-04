/**
 * 合规公示配置
 *
 * ⚠️ 备案号尚未取得（项目当前处于 ICP 备案中，主站 Vercel 全站 307 到
 *    icp-maintenance.html）。拿到真实号码后，**只改这两个常量**即可全站生效。
 *
 * · ICP 备案号格式：xxICP备xxxxxxxxxxx号（省份前缀 + 主体编号）
 *   查询地址：https://beian.miit.gov.cn/
 * · 公安网安备案号格式：xxxxxxxxxxxx号
 *   查询地址：https://beian.gov.cn/
 */

/** ICP 备案号（空 = 备案中，页面显示「备案中」占位） */
export const ICP_NUMBER = ''

/** 公安网安备案号（空 = 未取得） */
export const POLICE_NUMBER = ''

/** 版权主体全称 */
export const COPYRIGHT_HOLDER = '华祺云师'

/** 版权起始年份 */
export const COPYRIGHT_SINCE = 2025

export const ICP_LOOKUP_URL = 'https://beian.miit.gov.cn/'
export const POLICE_LOOKUP_URL = 'https://beian.gov.cn/'

export const SITE_NAME = '华祺云师AI'
export const SITE_DOMAIN = 'huqiyunshiai.online'

export function getCopyrightText(): string {
  const year = new Date().getFullYear() > COPYRIGHT_SINCE
    ? `${COPYRIGHT_SINCE}-${new Date().getFullYear()}`
    : String(COPYRIGHT_SINCE)
  return `© ${year} ${COPYRIGHT_HOLDER}`
}
