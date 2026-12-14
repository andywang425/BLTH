import { useBiliStore } from '@/stores'
import Cookie from '@/library/cookie'
import type { BiliCookies } from '@/types'
import BaseModule from '@/modules/BaseModule'
import ModuleCriticalError from '@/library/error/ModuleCriticalError'

class Cookies extends BaseModule {
  /**
   * 获取 Cookies
   *
   * bili_jct: 常作为参数 csrf 在请求中出现
   * LIVE_BUVID: 如果用户以前从来没看过直播，这个 cookie 可能不存在，会在某个 API 的响应中被设置
   * buvid3: 作为参数 buvid 在请求中出现，目前仅在主站 API 中使用
   *
   * LIVE_BUVID 缺失只会影响【观看直播】任务，不能让整个脚本停止运行
   */
  private async getCookies(): Promise<BiliCookies> {
    const cookies = await Cookie.getAsync(['bili_jct', 'buvid3'], 12e3)
    this.logger.log('必须的 cookie 已获取', {
      bili_jct: !!cookies.bili_jct,
      buvid3: !!cookies.buvid3,
    })

    // 不等待 LIVE_BUVID，它可能在页面加载一段时间后才被设置
    const LIVE_BUVID = await Cookie.get('LIVE_BUVID')
    if (!LIVE_BUVID) {
      this.logger.warn('未获取到 LIVE_BUVID，【观看直播】任务将使用 buvid3 作为替代')
    }

    return { ...cookies, LIVE_BUVID }
  }

  public async run(): Promise<void> {
    try {
      useBiliStore().cookies = await this.getCookies()
    } catch (error: any) {
      throw new ModuleCriticalError(this.moduleName, error.message)
    }
  }
}

export default Cookies
