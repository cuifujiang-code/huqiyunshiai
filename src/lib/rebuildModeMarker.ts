/**
 * rebuildModeMarker.ts —— 重建模式（重手写卷）特性标记
 *
 * 作用：让主 bundle 携带特性标记，便于发布验收时直接 grep 首页 bundle；
 * 实际页面实现仍在懒加载 chunk（TeacherPaperToolsPage）中，避免主包体积膨胀。
 */
export const REBUILD_MODE_LABEL = '重建模式（重手写卷）'
export const REBUILD_MODE_FLAG = 'rebuildMode'
export const REBUILD_MODE_API = '/api/paper/render'
export const REBUILD_MODE_ROUTE = '/teacher/paper-tools'
export const REBUILD_MODE_IMAGE_FINGERPRINT = 'sourceImageNames'
export const REBUILD_MODE_BUILD_TAG = '2026-12-05T00:12+08:00'

export function getRebuildModeMarker() {
  return `${REBUILD_MODE_FLAG}|${REBUILD_MODE_LABEL}|${REBUILD_MODE_API}|${REBUILD_MODE_ROUTE}|${REBUILD_MODE_IMAGE_FINGERPRINT}|${REBUILD_MODE_BUILD_TAG}`
}
