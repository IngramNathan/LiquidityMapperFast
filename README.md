# LiquidityMapperFast · BTC 永续模拟交易

[模拟持仓](https://svideos.cc/btc/) · [历史回测](https://svideos.cc/btc/?research=1) · [实时热力图](https://svideos.cc/btc/map/)

这个分支把多交易所的流动性热力图和 BTCUSDT 永续合约模拟放在一起。可以先看订单簿上的买卖盘集中在哪里，再对照策略何时挂单、成交、加仓和平仓。

![BTC 流动性热力图，右侧为订单簿和成交量分布](docs/images/hero.jpg)

## 数据如何流动

币安现货与永续合约的已收盘 K 线提供信号，Bybit 永续合约的行情、标记价格和资金费率用于模拟成交与计价。信号确认后等待一分钟，价格达到条件才可能成交。页面里的本金只用于换算显示金额。

**仅供模拟研究。** 程序无需交易账户密钥，也不会向交易所发单。历史收益受成交顺序、手续费和滑点假设影响，无法保证未来表现。

## 本地运行

需要 Node.js 22.13 以上的 22.x 版本，或 23.4 及以上版本。在仓库根目录运行以下命令，启动热力图和行情记录服务。

```sh
npm ci
npm run dev
```

打开 [本地热力图](http://127.0.0.1:8787/)。策略模拟由独立进程运行。要构建并验证模拟站，在没有开发服务运行的工作目录中执行以下命令。

```sh
npm run build:btc
npm run test:btc
```

热力图输出到 `dist/`，策略页面输出到 `build/strategy/`。按[策略运行说明](docs/reference.md#btc-strategy-assistant)配置快照路径与私有状态目录，再启动策略进程。服务器配置示例在 [deploy/btc](deploy/btc/)。

## 许可与致谢

本分支基于 [Karl 的 LiquidityMapperFast](https://github.com/Karlheinzniebuhr/LiquidityMapperFast)，代码采用 [MIT 许可](LICENSE)。使用上游托管数据时，请遵守[数据署名条款](https://liquiditymapper.com/terms/#data-credit)，在数据展示处标明 [Data: liquiditymapper.com](https://liquiditymapper.com/)。
