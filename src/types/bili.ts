type CookieNames = 'bili_jct' | 'LIVE_BUVID' | 'buvid3'

/**
 * 必须获取到的 cookie
 *
 * LIVE_BUVID 只用于【观看直播】任务，某些情况下可能不存在（例如用户从未观看过直播），
 * 因此不是必须的
 */
type RequiredCookieNames = Exclude<CookieNames, 'LIVE_BUVID'>

type BiliCookies = Record<RequiredCookieNames, string> & {
  /** 某些情况下可能不存在 */
  LIVE_BUVID?: string
}

// 获取中：loading，获取成功：loaded，获取失败：error
type FansMedalsStatus = 'loading' | 'loaded' | 'error'

interface FansMedalsMeta {
  status?: FansMedalsStatus
  lastFetchStartedAt?: number
  lastFetchFinishedAt?: number
}

export type { BiliCookies, FansMedalsStatus, FansMedalsMeta }
