import { delayToNextMoment, isNowAfter, isNowBefore, isTimestampToday, tsm } from '@/library/luxon'
import BAPI from '@/library/bili-api'
import { useBiliStore, useModuleStore, usePlayerStore } from '@/stores'
import Logger from '@/library/logger'
import CryptoJS from 'crypto-js'
import Cookie from '@/library/cookie'
import { sleep } from '@/library/utils'
import type { ModuleStatusTypes, RunAtMoment } from '@/types'
import MedalModule from '@/modules/dailyTasks/liveTasks/medalTasks/MedalModule'
import type { LiveData } from '@/library/bili-api/data'

interface SpyderData {
  benchmark: string
  device: string
  ets: number
  id: string
  time: number
  ts: number
  ua: string
}

class RoomHeart {
  constructor(
    roomID: number,
    areaID: number,
    parentID: number,
    ruid: number,
    targetSeconds: number,
  ) {
    this.roomID = roomID
    this.areaID = areaID
    this.parentID = parentID
    this.ruid = ruid
    this.targetSeconds = targetSeconds
  }

  private logger = new Logger('RoomHeart')

  /** 已观看时间（秒） */
  private watchedSeconds: number = 0

  /** 目标观看时间（秒） */
  private readonly targetSeconds: number

  private readonly areaID: number
  private readonly parentID: number
  private readonly roomID: number
  /** 主播的 UID */
  private readonly ruid: number
  private seq = 0

  /** 计算签名和发送请求时均需要 JSON.stringify */
  private get id(): number[] {
    return [this.parentID, this.areaID, this.seq, this.roomID]
  }

  /** 心跳使用的 buvid，优先使用 LIVE_BUVID */
  private buvid?: string

  private uuid = crypto.randomUUID()

  /** 计算签名和发送请求时均需要 JSON.stringify */
  private device: string[] = []
  /** 浏览器 user agent */
  private ua = navigator.userAgent

  private heartBeatInterval!: number
  private secretKey!: string
  private secretRule!: number[]
  /** ets */
  private timestamp!: number
  /** 下一次 X 心跳的目标发送时间 */
  private nextHeartbeatAt = 0

  private static readonly HEARTBEAT_WAIT_SLICE_MS = 1000
  private static readonly HEARTBEAT_DRIFT_WARN_MS = 5000

  /**
   * 获取心跳使用的 buvid
   *
   * LIVE_BUVID 在某些情况下可能不存在（例如用户从未观看过直播），此时使用 buvid3 代替
   */
  private async getBuvid(): Promise<string | undefined> {
    const cookies = useBiliStore().cookies
    // 本模块运行时机较晚，LIVE_BUVID 可能此时才被 B站 设置
    const liveBuvid = cookies?.LIVE_BUVID ?? (await Cookie.get('LIVE_BUVID'))

    if (liveBuvid) {
      return liveBuvid
    }

    if (cookies?.buvid3) {
      this.logger.warn('缺少 LIVE_BUVID，将使用 buvid3 作为心跳的 buvid')
      return cookies.buvid3
    }

    return undefined
  }

  /**
   * 开始心跳
   *
   * @returns 是否成功观看过任意时长
   */
  public async start(): Promise<boolean> {
    this.buvid = await this.getBuvid()

    if (!this.buvid) {
      this.logger.error(`缺少buvid，无法为直播间 ${this.roomID} 执行观看直播任务，请尝试刷新页面`)
      return false
    }

    this.device = [this.buvid, this.uuid]
    await this.E()
    return this.watchedSeconds > 0
  }

  private setHeartbeatState(data: {
    heartbeat_interval: number
    secret_key: string
    secret_rule: number[]
    timestamp: number
  }) {
    ;({
      heartbeat_interval: this.heartBeatInterval,
      secret_key: this.secretKey,
      secret_rule: this.secretRule,
      timestamp: this.timestamp,
    } = data)

    // 根据观察，心跳响应中的 timestamp = 上次心跳响应中的 timestamp + 上次心跳响应中的 heartbeat_interval
    // 如果是第一次心跳，timestamp = 发心跳时的秒级时间戳 -1或-2（可能是B站服务器的时间不准？误差不大实测可忽略）
    // 总是使用最新心跳中返回的 timestamp 和 heartBeatInterval 来计算下次发送的时间
    // 如果每次心跳后固定等待 heartBeatInterval 秒，发送时间误差会随时间推移变得越来越大
    this.nextHeartbeatAt = (this.timestamp + this.heartBeatInterval) * 1000
  }

  /**
   * 等待下一次心跳的发送时间到来，期间每隔一段时间检查一次剩余时间
   */
  private async waitForNextHeartbeat(): Promise<void> {
    while (true) {
      const remaining = this.nextHeartbeatAt - tsm()

      if (remaining <= 0) {
        const drift = -remaining
        if (drift >= RoomHeart.HEARTBEAT_DRIFT_WARN_MS) {
          this.logger.warn(
            `直播间 ${this.roomID} 的 X 心跳发送已滞后 ${(drift / 1000).toFixed(2)} 秒，下次心跳可能触发服务端 time check failed`,
          )
        }
        return
      }
      await sleep(Math.min(remaining, RoomHeart.HEARTBEAT_WAIT_SLICE_MS))
    }
  }

  /**
   * E心跳，开始时发送一次
   */
  private async E(): Promise<void> {
    try {
      const response = await BAPI.liveTrace.E(this.id, this.device, this.ruid)
      this.logger.log(
        `BAPI.liveTrace.E(${this.id}, ${this.device}, ${this.ruid}) response`,
        response,
      )
      if (response.code === 0) {
        this.seq += 1
        this.setHeartbeatState(response.data)
        await this.waitForNextHeartbeat()
        return this.X()
      } else {
        this.logger.error(
          `直播间 ${this.roomID} 的 E 心跳失败，无法继续执行观看直播任务，跳过该房间`,
          response.message,
        )
      }
    } catch (error) {
      this.logger.error(
        `直播间 ${this.roomID} 的 E 心跳出错，无法继续执行观看直播任务，跳过该房间`,
        error,
      )
    }
  }

  /**
   * X心跳，E心跳过后都是X心跳
   */
  private async X(): Promise<void> {
    while (true) {
      if (isNowAfter(23, 58) || isNowBefore(0, 5)) {
        this.logger.log(`即将或刚刚发生跨天，停止直播间 ${this.roomID} 的X心跳`)
        return
      }

      try {
        const spyderData: SpyderData = {
          id: JSON.stringify(this.id),
          device: JSON.stringify(this.device),
          ets: this.timestamp,
          benchmark: this.secretKey,
          time: this.heartBeatInterval,
          ts: tsm(),
          ua: this.ua,
        }
        // 签名
        const s = this.spyder(JSON.stringify(spyderData), this.secretRule)

        const response = await BAPI.liveTrace.X(
          s,
          this.id,
          this.device,
          this.ruid,
          this.timestamp,
          this.secretKey,
          this.heartBeatInterval,
          spyderData.ts,
        )
        this.logger.log(
          `BAPI.liveTrace.X(${s}, ${this.id}, ${this.device}, ${this.ruid}, ${this.timestamp}, ${this.secretKey}, ${this.heartBeatInterval}, ${spyderData.ts}) response`,
          response,
        )
        if (response.code === 0) {
          this.seq += 1
          this.watchedSeconds += this.heartBeatInterval
          this.logger.log(
            `直播间 ${this.roomID} 的第 ${this.seq - 1} 次 X 心跳成功，已观看 ${this.watchedSeconds} 秒`,
          )
          if (this.watchedSeconds >= this.targetSeconds) {
            // 达到目标观看时间，结束
            return
          }
          this.setHeartbeatState(response.data)
          await this.waitForNextHeartbeat()
          // 继续下一轮 X 心跳
        } else {
          this.logger.error(
            `直播间 ${this.roomID} 的 X 心跳失败，无法继续执行观看直播任务，跳过该房间（目前已观看 ${this.watchedSeconds} 秒）`,
            response.message,
          )
          return
        }
      } catch (error) {
        this.logger.error(
          `直播间 ${this.roomID} 的 X 心跳出错，无法继续执行观看直播任务，跳过该房间（目前已观看 ${this.watchedSeconds} 秒）`,
          error,
        )
        return
      }
    }
  }

  /**
   * wasm 导出的 spyder 函数的 javascript 实现
   * @param str 一个经过 JSON.stringify 的 json 字符串
   * @param rule secret_rule 数组
   * @returns s
   */
  private spyder(str: string, rule: number[]): string {
    const data: SpyderData = JSON.parse(str)
    const [parent_id, area_id, seq_id, room_id]: number[] = JSON.parse(data.id)
    const [buvid, uuid]: string[] = JSON.parse(data.device)
    const key: string = data.benchmark
    const newData = {
      platform: 'web',
      parent_id,
      area_id,
      seq_id,
      room_id,
      buvid,
      uuid,
      ets: data.ets,
      time: data.time,
      ts: data.ts,
    }
    let s = JSON.stringify(newData)
    for (const r of rule) {
      switch (r) {
        case 0:
          s = CryptoJS.HmacMD5(s, key).toString(CryptoJS.enc.Hex)
          break
        case 1:
          s = CryptoJS.HmacSHA1(s, key).toString(CryptoJS.enc.Hex)
          break
        case 2:
          s = CryptoJS.HmacSHA256(s, key).toString(CryptoJS.enc.Hex)
          break
        case 3:
          s = CryptoJS.HmacSHA224(s, key).toString(CryptoJS.enc.Hex)
          break
        case 4:
          s = CryptoJS.HmacSHA512(s, key).toString(CryptoJS.enc.Hex)
          break
        case 5:
          s = CryptoJS.HmacSHA384(s, key).toString(CryptoJS.enc.Hex)
          break
        default:
          s = CryptoJS.HmacMD5(s, key).toString(CryptoJS.enc.Hex)
      }
    }
    return s
  }
}

class WatchTask extends MedalModule {
  static runAt: RunAtMoment = 'window-load'

  config = this.medalTasksConfig.watch

  set status(s: ModuleStatusTypes) {
    useModuleStore().moduleStatus.DailyTasks.LiveTasks.medalTasks.watch = s
  }

  private playerStore = usePlayerStore()

  /**
   * 获取已点亮的粉丝勋章
   */
  private getMedals(): LiveData.FansMedalPanel.List[] {
    const fansMedals = useBiliStore().filteredFansMedals

    const result = fansMedals.filter(
      (medal) =>
        this.SHARED_MEDAL_FILTERS.meetWhiteOrBlackList(medal) &&
        this.SHARED_MEDAL_FILTERS.levelLt120(medal) &&
        this.SHARED_MEDAL_FILTERS.isLighted(medal),
    )

    if (this.config.isWhiteList) {
      this.sortMedals(result)
    }

    return result
  }

  /**
   * 获取指定直播间的 area_id 和 parent_area_id
   *
   * 出错时返回 [-1, -1]
   *
   * @param roomid 房间号
   * @returns [area_id, parent_area_id]
   */
  private async getAreaInfo(roomid: number): Promise<[number, number]> {
    try {
      const response = await BAPI.live.getInfoByRoom(roomid)
      this.logger.log(`BAPI.live.getInfoByRoom(${roomid}) response`, response)

      if (response.code === 0) {
        const room_info = response.data.room_info
        return [room_info.area_id, room_info.parent_area_id]
      } else {
        return [-1, -1]
      }
    } catch (error) {
      this.logger.error(
        `获取指定直播间的 area_id 和 parent_area_id(roomid = ${roomid}) 出错`,
        error,
      )
      return [-1, -1]
    }
  }

  public async run(): Promise<void> {
    this.logger.log('观看直播模块开始运行')

    await this.playerStore.waitForLiveStatus(0, {
      onNeedWait: () => {
        this.logger.log('当前直播间正在直播，直播结束后再执行观看直播任务')
      },
    })

    if (!isTimestampToday(this.config._lastCompleteTime)) {
      await this.waitForLightTask()

      if (!(await MedalModule.waitForFansMedals())) {
        this.logger.error('粉丝勋章数据不存在，不执行观看直播任务')
        this.status = 'error'
        return
      }

      this.status = 'running'
      const fansMedals = this.getMedals()

      if (fansMedals.length > 0) {
        let allCompleted = true

        for (let i = 0; i < fansMedals.length; i++) {
          if (isNowAfter(23, 55) || isNowBefore(0, 5)) {
            this.logger.log('即将或刚刚发生跨天，提早结束本轮观看直播任务')
            allCompleted = false
            break
          }

          const medal = fansMedals[i]
          const roomid = medal.room_info.room_id
          const uid = medal.medal.target_id
          const nick_name = medal.anchor_info.nick_name
          const medal_name = medal.medal.medal_name

          const medalData = await this.fetchMedalData(uid)
          if (!medalData) {
            this.logger.error(
              `粉丝勋章【${medal_name}】 无法获取主播【${nick_name}】（UID：${uid}，直播间：${roomid}）的粉丝团升级任务信息，跳过观看直播任务`,
            )
            continue
          }

          if (medalData.reach_free_intimacy_limit) {
            this.logger.warn(
              `粉丝勋章【${medal_name}】（主播【${nick_name}】，UID：${uid}，直播间：${roomid}）已达到储蓄亲密度上限（已储蓄 ${medalData.free_intimacy} 亲密度，投喂一个粉丝灯牌即可领取这些亲密度），无法通过观看直播获取更多亲密度，跳过观看直播任务`,
            )
            continue
          }

          const item = MedalModule.findTaskInfo(medalData.task_info, 'watchLive')
          if (!item) {
            this.logger.error(
              `粉丝勋章【${medal_name}】 无法在主播【${nick_name}】（UID：${uid}，直播间：${roomid}）的粉丝团升级任务信息中找到观看直播任务，跳过观看直播任务`,
            )
            continue
          }

          if (item.is_done) continue

          const parsed = MedalModule.parseDailyLimit(item.sub_title)
          if (!parsed) {
            this.logger.error(
              `粉丝勋章【${medal_name}】 无法解析主播【${nick_name}】（UID：${uid}，直播间：${roomid}）的观看直播任务的每日上限信息，跳过观看直播任务`,
            )
            continue
          }
          if (parsed.current >= parsed.limit) continue

          // 一轮的观看时间（默认 15 分钟）
          const minutes = MedalModule.parseTitleCount(item.title) ?? 15
          // 目标轮次（每日上限或配置的目标轮次）
          const target = this.config.useTargetRounds
            ? Math.min(parsed.limit, this.config.targetRounds)
            : parsed.limit
          // 剩余观看秒数 = (目标轮次 - 已完成轮次) × 分钟数 × 60s
          const remainingSeconds = (target - parsed.current) * minutes * 60

          if (remainingSeconds <= 0) {
            // 今日观看时间已达到目标值，跳过
            continue
          }

          const [area_id, parent_area_id] = await this.getAreaInfo(roomid)

          if (area_id > 0 && parent_area_id > 0) {
            // area_id 和 parent_area_id 都大于 0，说明直播间设置了分区，心跳有效
            this.logger.log(
              `粉丝勋章【${medal_name}】 开始直播间 ${roomid}（主播【${nick_name}】，UID：${uid}）的观看直播任务，目标时长 ${remainingSeconds / 60} 分钟`,
            )

            const hasWatchingProgress = await new RoomHeart(
              roomid,
              area_id,
              parent_area_id,
              uid,
              remainingSeconds,
            ).start()

            if (hasWatchingProgress) {
              const verifiedCompleted = await this.confirmTaskCompletedAfterUpdate(
                medal,
                'watchLive',
                this.config.useTargetRounds ? target : undefined,
              )
              if (!verifiedCompleted) {
                allCompleted = false
              }
            } else {
              allCompleted = false
            }
          }
        }

        this.status = 'done'
        if (allCompleted) {
          this.config._lastCompleteTime = tsm()
          this.logger.log('观看直播任务已完成')
        } else {
          this.logger.warn(
            '观看直播任务结束，未能完成部分粉丝勋章的观看直播任务，下次运行会继续尝试',
          )
        }
      } else {
        this.status = 'done'
        this.config._lastCompleteTime = tsm()
      }
    } else {
      if (isNowBefore(0, 5)) {
        this.logger.log('昨天的观看直播任务已经完成过了，等到今天的00:05再执行')
      } else {
        this.logger.log('今天已经完成过观看直播任务了')
        this.status = 'done'
      }
    }

    const diff = delayToNextMoment()
    this.nextRunTimer = setTimeout(() => this.run(), diff.ms)
    this.logger.log('距离观看直播模块下次运行时间:', diff.str)
  }
}

export default WatchTask
