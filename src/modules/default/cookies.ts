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
   * buvid3: 作为参数 buvid 在请求中出现，目前仅在主站 API 中使用
   */
  private getCookies(): Promise<BiliCookies> {
    return Cookie.getAsync(['bili_jct', 'buvid3'], 12e3)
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
