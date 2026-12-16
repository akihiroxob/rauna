---
name: esp32-crash-investigation
description: ESP32-S3 ファームウェアの再起動ループ・クラッシュ（Guru Meditation、Stack overflow、Double exception、LoadProhibited、Interrupt WDT など）の原因調査手順。シリアルログの取得、addr2line でのバックトレース解読、タスクスタック範囲との照合、仮説の切り分け、長時間検証までを扱う。firmware/ の実機が落ちる・再起動を繰り返すと言われたときに使う。
---

# ESP32 クラッシュ調査

## 前提

- ビルド：`cd firmware && source ~/export-esp.sh && cargo build --locked --release`
- ELF：`firmware/target/xtensa-esp32s3-espidf/release/rauna-firmware`
- addr2line：`~/.rustup/toolchains/esp/xtensa-esp-elf/esp-*/xtensa-esp-elf/bin/xtensa-esp32s3-elf-addr2line`
- ポート：通常 `/dev/cu.usbmodem1101`（`ls /dev/cu.usbmodem*` で確認）
- 試行錯誤は `docs/development-log.md` に随時記録する。外れた仮説、短時間で誤判定した実験も書く。

## 手順

### 1. ポートの確保

```sh
lsof /dev/cu.usbmodem1101; pgrep -fl espflash
```

ほかのセッション（Codex など）の monitor がポートを握っていることがある。止めてよいかは利用者に確認する。

### 2. 書き込みとログ取得

`espflash monitor` を単独で動かすとログを取れないことがある。`flash --monitor` をサブシェルでバックグラウンド実行し、ファイルに保存する。

```sh
cd firmware && (espflash flash --chip esp32s3 --port /dev/cu.usbmodem1101 \
  --non-interactive --monitor --skip-update-check \
  target/xtensa-esp32s3-espidf/release/rauna-firmware > $SCRATCH/run.log 2>&1 &)
# 終了時
pkill -f "espflash flash"
```

過去のシリアル出力は `~/.codex/sessions/` の Codex セッションログにも残っていることがある。

### 3. クラッシュの集計

```sh
grep -nE "Guru|Rebooting|overflow|Double exception|Backtrace|WDT" run.log
```

- 落ちた種類、タスク名、PC、Backtrace、EXCVADDR を全件並べ、共通点を探す。
- 毎回同じ謎の番地が出る場合は強い手がかりになる（PSRAM 0x3c... や DRAM 0x3fc... など）。

### 4. バックトレースの解読

```sh
xtensa-esp32s3-elf-addr2line -pfiaC -e <ELF> 0x4200xxxx 0x4037xxxx ...
```

### 5. メモリ破壊かどうかを見分ける

- 診断用に `uxTaskGetStackHighWaterMark` や `pxTaskGetStackStart` でスタックの残量と範囲を出す。全タスクの一覧が必要なときは `uxTaskGetSystemState` を使う（`CONFIG_FREERTOS_USE_TRACE_FACILITY=y` が必要）。
- 例外時の A レジスタや EXCVADDR を、各タスクのスタック範囲と照らし合わせる。**スタックの残量が十分なのにスタック内容が壊れている場合は、自分の使いすぎではなく外部からの破壊を疑う。**
- `CONFIG_HEAP_POISONING_COMPREHENSIVE` と `heap_caps_check_integrity_all` でヒープを確認する。ヒープが正常なら、スタックか静的領域の破壊を疑う。
- 一時的な sdkconfig の変更は、元の `sdkconfig.defaults` をスクラッチに退避してから行い、最後に戻す。

### 5b. デバッガでパニックの瞬間に止める

内蔵 USB-JTAG で OpenOCD と GDB をつなぐと、パニック処理の入口（`_DoubleExceptionVector` など）で止まり、レジスタウィンドウとスタックを壊れたまま読める。シリアルのログ取得と同時に使える。

```sh
OCD=~/.espressif/tools/openocd-esp32/v0.12.0-esp32-*/openocd-esp32
$OCD/bin/openocd -s $OCD/share/openocd/scripts -c "set ESP_FLASH_SIZE 0" -f board/esp32s3-builtin.cfg &
~/.espressif/tools/xtensa-esp-elf-gdb/*/xtensa-esp-elf-gdb/bin/xtensa-esp32s3-elf-gdb -batch -x dump.gdb <ELF>
```

- `ESP_FLASH_SIZE 0` がないと flash の確認に失敗して GDB の接続を拒否し、実機の動作も乱れる。
- dump.gdb の例：`target extended-remote :3333` → `mon reset halt` → `continue` → `info registers` → `x/256xw <SP付近>` → `thread apply all bt 12`
- 書き込み（espflash）の前に OpenOCD を止める。
- スタック上の `0x8xxxxxxx`／`0x4xxxxxxx` の値は戻り番地なので、addr2line でどの関数の中にいたかがわかる。

### 6. 仮説の切り分け

- 機能を1つずつ外して試す（レンダラー、ネット同期、ハードウェア暗号、周辺機器のスレッドなど）。
- タスクのコア配置も試す。rauna では Wi-Fi と lwIP を Core 1 に固定（`CONFIG_ESP_WIFI_TASK_PINNED_TO_CORE_1`、`CONFIG_LWIP_TCPIP_TASK_AFFINITY_CPU1`）すると、Core 0 のメインタスクの二重例外が止まった。
- **周期的に割り込みを起こす周辺機器のスレッド（タッチの I2C ポーリングなど）は要注意。** 止めると再現しなくなることがある。ただし原因そのものとは限らず、別の不具合を表に出しているだけのこともある（rauna では、タイムアウトを延ばしても新ドライバに替えても再現した）。
- 疑わしい経路は、条件を悪化させて再現させる（例：タイムアウトを 1ms にする）。そのときのバックトレースと番地が、これまでのクラッシュと一致するか確かめる。

### 7. 検証

- **30分以上を2回、同期を複数回はさんで動かす。** 200秒や10分の無事故で「直った」と誤判定した前例がある。
- 判定：同期スレッドの開始ログ（例：`diag pthread sync start`）で同期の回数を数え（`Inbox sync:` は状態が変わったときしか出ないので使わない）、Guru / Rebooting が0件であることを確認する。
- 診断コードを外したあと、修正版をもう一度書き込んで確認する。

## 終わり方

- 一時的な診断コードと sdkconfig の変更を戻す。ほかのエージェントが入れたコードは勝手に消さず、利用者に確認する。
- `docs/development-log.md` に、原因、証拠、修正、検証時間、外れた仮説、教訓を書く。
- 参考：`docs/development-log.md` の「同期後の再起動をタッチの I2C タイムアウトで直す」
