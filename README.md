# @nerima-games/mc-audio

## 責務

WebAudio エンジン・効果音キューレジストリ・音楽コンテキスト（BGM 状態機械）・**字幕イベント発行**。

## 依存

`effect` と `@nerima-games/mc-kernel` のみ。

mc-audio は**シンク**である。押し込まれる側であって、押し返さない。
特に `mc-sim` を import してはならない（「プレイヤーはどこ？」は呼び出し側が渡す）。

mc-audio に依存するのは `mx-gameplay` と `mx-ui` の 2 つである。

## 最重要の不変条件: 字幕はオーディオゲートより前に発火する

**音が出せない状態でも字幕は出る。** 例外は無い。

- プレイヤーがミュートした → 字幕は出る（`reason: 'muted'`）
- ブラウザが自動再生を拒否した → 字幕は出る（`reason: 'gate-blocked'`）
- オーディオバックエンドが存在しない → 字幕は出る（`reason: 'unavailable'`）

字幕は耳が聞こえない、あるいはミュートで遊ぶプレイヤーのためにある。
オーディオが有効かどうかで門を作ると、まさにその人たちから字幕が消える。

参照実装で確定した挙動であり、ソースに理由まで書かれている
（`packages/game/application/sound-manager.ts:43-48`）。
ただし参照実装は**3 つあるゲートのうち 1 つしかテストしていなかった**。
`test/caption-gate.test.ts` が 3 つとも固定している。

## ドキュメント

実装に必要な情報は全て [`docs/`](./docs/) にある。

| ファイル | 内容 |
| --- | --- |
| [docs/architecture.md](./docs/architecture.md) | 4 階層、16 リポジトリ依存グラフ、mc-audio の位置 |
| [docs/responsibility.md](./docs/responsibility.md) | 責務と非スコープ |
| [docs/public-api.md](./docs/public-api.md) | 公開 API（参照実装で検証済み） |
| [docs/minecraft-sounds.md](./docs/minecraft-sounds.md) | ホストが渡す `sounds.json` 形式のデータ、バリアント、サウンド再生 |
| [docs/design-notes.md](./docs/design-notes.md) | 設計注意 + 回帰テスト |
| [docs/porting.md](./docs/porting.md) | 移植元と実測 LOC |
| [docs/testing.md](./docs/testing.md) | 検証要件と完了条件 |
| [docs/versioning.md](./docs/versioning.md) | 0.x → 1.0.0、publish 方針 |

## 開発

### セットアップ

```console
$ direnv allow          # flake.nix の devShell で nodejs_24 + corepack + oxlint + ast-grep が入る
$ pnpm install
```

Nix を使わない場合は Node.js 24 以上と pnpm 11.24 以上（`corepack` 推奨）、
および oxlint / ast-grep のバイナリを別途用意する。

> **注意**: ツールチェーンは `devenv.nix` から `flake.nix` + `flake.lock` に移行済みである。
> `flake.lock` はコミットされているので、`nix develop`（`.envrc` は `use flake`）は
> 誰の手元でも同じ nixpkgs に解決される。`devenv.nix` / `devenv.lock` はもう存在しない。

### コマンド

| コマンド | 内容 |
| --- | --- |
| `pnpm typecheck` | build / test / preview の全 TypeScript プロジェクトを型検査 |
| `pnpm lint` | oxlint + `ast-grep scan`。oxlint がこのリポジトリ唯一の lint/format 設定。**`--deny-warnings` 付きで走る**ため、`warn` のルールもビルドを落とす。`ast-grep scan` は oxlint が実装していない構造的なゲート（`no-wall-clock-read`）を担う |
| `pnpm lint:fix` | oxlint の自動修正 |
| `pnpm test` | vitest（`@effect/vitest` の `it.effect`） |
| `pnpm test:watch` | vitest watch |
| `pnpm test:coverage` | カバレッジ計測（文・分岐・関数・行の閾値は各 100%。[docs/testing.md](./docs/testing.md) 参照） |
| `pnpm build` | `scripts/clean-dist.mjs` で `dist/` を掃除してから `tsconfig.release.json` から declaration / source map 付きの `dist/` を生成し、続けて `tsconfig.analyze.json` で `mc-audio-analyze` を `dist/analyze/` に出力 |
| `pnpm package:verify` | `pnpm build` してから `scripts/verify-package.mjs` でパッケージ境界を検証 |
| `pnpm verify` | `typecheck && lint && test`（TEST_STANDARD §1 の 3 段。カバレッジと `package:verify` は CI の別 step） |

依存境界（`@nerima-games/*` の import 制限）は `.oxlintrc.json` の `no-restricted-imports`（`error`）
が担う。

### 録音の解析

`mc-audio-analyze <file> [--scenes t1,t2,...] [--scene-tracks day,night,...] [--min-period 16] [--max-silence 5]` は、ffmpeg で録音（WebM/Opus など）を 48 kHz ステレオの float に復号して JSON を stdout に出す。ffmpeg は PATH から探す（devShell に入っている）。解析が走れば終了コードは 0 で、判定は報告の `pass` を読む。復号に失敗した場合と引数の誤りは 1。リポジトリ内では `pnpm audio:analyze <file>`。実装は `scripts/audio-analysis.ts`（純関数のストリーミング解析器）と `scripts/analyze-audio.ts`（復号と CLI）。

| 項目 | 定義 |
| --- | --- |
| 音量（LUFS） | ITU-R BS.1770-4 の K 特性を通した 100 ms ブロックのエネルギーから求める。`timeline` は 1 秒ごとの momentary（400 ms 窓）と short-term（3 s 窓、3 秒未満は null）。integrated は 400 ms 窓を 100 ms 刻みで並べ、絶対ゲート −70 LUFS と相対ゲート −10 LU の 2 段で絞る。完全な無音は null |
| クリップ | 同じチャンネルで `|x| ≥ 0.999` が 3 サンプル以上続く区間を 1 回と数える（0 dBFS の正弦波の頂点は数えない）。0 なら pass |
| 無音 | 100 ms ブロックの RMS が −60 dBFS 未満の連続区間のうち 1 秒以上を `intervals` に列挙する。最長が `--max-silence`（既定 5 秒）以下なら pass |
| 繰り返しの周期 | 16384 サンプル窓・0.25 秒刻みのクロマ（110〜4000 Hz、12 半音）を時間平均で中心化し、ゼロ遅れで正規化した自己相関を取る。2 秒以上の遅れで最初に現れる極大のうち相関 0.5 以上のものの遅れが周期。`--min-period`（既定 16 秒）以上なら pass。極大が無ければ null で fail。探索する遅れは 120 秒未満に限る |
| 場面の切り替え | クロマの新規性（各時刻の前 3 秒と後 3 秒の平均クロマのコサイン距離）が 0.25 以上の極大を曲の入れ替わりとみなす。`--scenes` の各時刻 t について、t から 5 秒以内に極大があれば pass。録音が短く前後 3 秒のクロマを確保できないために極大を見られない場合は、pass を false のまま `unverifiable` に理由を出して「未切替」と区別する |
| 曲の照合 | `--scene-tracks` に「開始時の曲、各時刻の後の曲」を `--scenes` より 1 つ多く渡すと、合否はクロマではなく同梱の曲（`audio/music/<名前>.ogg`）との正規化相互相関で決める。t の前 3 秒が前の曲、t+5 から t+8 秒が後の曲とそれぞれ 0.8 以上で一致すれば pass。曲の再開で挟まる無音（-60 dBFS 未満が 20 ms 以上）は窓から抜き、前後をつないで照合する。つなぎ目が 1 か所のときは、無音と一緒に抜けた小さい音の分として、同梱の曲の側を最大 10 ms 読み飛ばす。このとき相関は前後それぞれで正規化し、低い方を値にする。片側が 0.25 秒未満ならその側を捨て、長い側だけを照合する。残りが 2 秒未満なら不一致とする。再開の瞬間にほかの音が鳴っていると無音にならず、正しい切り替えでも不一致になる。切り替えの上限は実効で約 4.5〜4.75 秒。`swapAtSec` はクロマの極大のまま参考値として残る。録音がこの範囲を含まなければ `unverifiable` に理由を出す |

### 構成

```
src/index.ts                       公開バレル
src/domain/
  backend-port.ts   AudioBackendPort、AudioAvailability（3 状態のゲート）
  caption.ts        CaptionEvent、CaptionStream、visibleCaptions（純関数）
  cue.ts            キューロスターと定義テーブル
  engine.ts         planCue（純関数）と SoundCuePort。★字幕→ゲートの順序
  minecraft-music-data.ts     Minecraft BGM 定義・正規化・選択
  minecraft-music-planner.ts  Minecraft BGM 状態機械（純関数）
  minecraft-music.ts          上記の公開 re-export
  minecraft-ambient-sounds-data.ts     Minecraft ambient 定義・正規化
  minecraft-ambient-sounds-planner.ts  Minecraft ambient 状態機械（純関数）
  minecraft-ambient-sounds.ts          上記の公開 re-export
  minecraft-sounds* sounds.json 形式の解析・マージ・バリアント解決・再生計画
  minecraft-sound-player.ts  mc-kernel の Position / ClockPort を使う高水準再生
  audio-sample.ts  ホスト非依存の sample manifest 型
  volume.ts         音量カテゴリと gain 算術
  webaudio-adapter.ts  WebAudio の生成・decode・cache・再生
test/                             Vitest テストスイート（DOM も fake timer も使わない）
docs/                             実装情報
```

## なぜ DOM を持たないのか

`tsconfig.base.json` の `lib` に `"DOM"` が**入っていない**。
オーディオのリポジトリとしては奇妙に見えるが、意図的である。

ドメインの計画・キューレジストリ・音量算術・BGM 状態機械・字幕ストリームは純粋である。
`"DOM"` を締め出すことで WebAudio 固有の部分が `AudioBackendPort` の裏に**強制的に**回り、
jsdom も `AudioContext` も無しでドメイン部分をテストできる。

WebAudio アダプタは最後に書かれ、ブラウザAPIを注入可能な構造型の境界に閉じ込めている。

## 現状

WebAudio アダプタは実装済みである。ユーザジェスチャからの `unlock`、cue sample/tone の再生と停止、
master volume と mute、同時音数上限、Node/SSR の安全な unavailable fallback、
視線方向に追従する左右定位、冪等な `dispose` を提供する。ブラウザAPIは `WebAudioGlobalSurface` として注入するため、
全分岐を Node 上の fake で単体テストできる。

- **キューロスターは 17 個。** 参照実装の効果音ロスターを移植済み
- **オリジナルPCMサンプルを同梱。** `createOriginalSampleManifest()` は全 cue と End/portal 用の短い16-bit mono WAVを実行時生成する。外部アセット、DOM、fetch、著作権付き素材は不要
- URL または独自 `ArrayBuffer` の manifest も引き続き指定でき、未ロード・失敗時は tone 合成へフォールバックする
- ホストが渡す `sounds.json` 形式のデータについて、namespace、replace マージ、weight バリアント、subtitle、attenuation を解析し、URL manifest と再生計画へ変換できる
- **サウンドボードプレビューは実装済み**（`apps/preview-soundboard`）
- **ビルドは実装済み。** `pnpm build` が `dist/`、型宣言、source map を生成し、`exports` は release 出力を指す。publish は公開判断と registry 認証を伴うため、このリポジトリでは実行していない
- **カバレッジ閾値は 100%。** 全対象指標をゲートとして検証する

### 標準サンプルバンク

```ts
import { Effect, Result } from 'effect'
import { createOriginalSampleManifest, makeWebAudioBackend } from '@nerima-games/mc-audio'

const manifest = createOriginalSampleManifest()
if (Result.isFailure(manifest)) {
  console.error(manifest.failure.message)
} else {
  const backend = await Effect.runPromise(makeWebAudioBackend({
    global: globalThis,
    sampleManifest: manifest.success,
  }))

  await Effect.runPromise(backend.preloadSamples())
}
```

生成器はDOM非依存で、同じ有効な `seed` と `sampleRate` から常に同じWAVを成功結果として返す。block break/place、
footstep、mob、rain/thunder、End dragon、eye/frame/portal、End ambienceを標準manifestで網羅する。

## License

MIT
