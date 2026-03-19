import { metaMorphoAbi } from "@morpho-org/uikit/assets/abis/meta-morpho";
import { metaMorphoFactoryAbi } from "@morpho-org/uikit/assets/abis/meta-morpho-factory";
import { vaultV2FactoryAbi } from "@morpho-org/uikit/assets/abis/vault-v2-factory";
import { Avatar, AvatarFallback, AvatarImage } from "@morpho-org/uikit/components/shadcn/avatar";
import { Card, CardContent } from "@morpho-org/uikit/components/shadcn/card";
import { Progress } from "@morpho-org/uikit/components/shadcn/progress";
import { Sheet, SheetTrigger } from "@morpho-org/uikit/components/shadcn/sheet";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@morpho-org/uikit/components/shadcn/table";
import useContractEvents from "@morpho-org/uikit/hooks/use-contract-events/use-contract-events";
import { getContractDeploymentInfo } from "@morpho-org/uikit/lib/deployments";
import { abbreviateAddress, formatBalanceWithSymbol, getTokenSymbolURI, Token } from "@morpho-org/uikit/lib/utils";
import { keepPreviousData } from "@tanstack/react-query";
import { blo } from "blo";
// @ts-expect-error: this package lacks types
import humanizeDuration from "humanize-duration";
import { useMemo } from "react";
import { Address, erc20Abi } from "viem";
import { useAccount, useChainId, useReadContracts } from "wagmi";

import { CtaCard } from "@/components/cta-card";
import { EarnSheetContent } from "@/components/earn-sheet-content";
import { RequestChart } from "@/components/request-chart";

export type VaultVersion = "v1" | "v2";

type DiscoveredVault = {
  address: Address;
  asset: Address;
  version: VaultVersion;
};

function TokenTableCell({ address, symbol, imageSrc }: Token) {
  return (
    <div className="flex items-center gap-2">
      <Avatar className="h-4 w-4 rounded-sm">
        <AvatarImage src={imageSrc} alt="Avatar" />
        <AvatarFallback delayMs={500}>
          <img src={blo(address)} />
        </AvatarFallback>
      </Avatar>
      {symbol ?? "－"}
      <span className="text-tertiary-foreground font-mono">{abbreviateAddress(address)}</span>
    </div>
  );
}

export function EarnSubPage() {
  const { address: userAddress } = useAccount();
  const chainId = useChainId();

  const urlSearchParams = new URLSearchParams(window.location.search);
  const isDev = urlSearchParams.has("dev");

  const [factory, factoryV1_1, factoryV2] = useMemo(
    () => [
      getContractDeploymentInfo(chainId, "MetaMorphoFactory"),
      getContractDeploymentInfo(chainId, "MetaMorphoV1_1Factory"),
      getContractDeploymentInfo(chainId, "VaultV2Factory"),
    ],
    [chainId],
  );

  // MARK: Fetch `MetaMorphoFactory.CreateMetaMorpho` on all factory versions so that we have all v1 deployments
  const {
    logs: { all: createMetaMorphoEvents },
    isFetching: isFetchingCreateMetaMorphoEvents,
    fractionFetched: ffCreateMetaMorphoEvents,
  } = useContractEvents({
    chainId,
    abi: metaMorphoFactoryAbi,
    address: factoryV1_1 ? [factoryV1_1.address].concat(factory ? [factory.address] : []) : [],
    fromBlock: factory?.fromBlock ?? factoryV1_1?.fromBlock,
    reverseChronologicalOrder: true,
    // This event is explictly whitelisted for our private RPC log service
    eventName: "CreateMetaMorpho",
    strict: true,
    query: { enabled: chainId !== undefined },
  });

  // MARK: Fetch `VaultV2Factory.CreateVaultV2` for v2 vault deployments
  const {
    logs: { all: createVaultV2Events },
    isFetching: isFetchingCreateVaultV2Events,
    fractionFetched: ffCreateVaultV2Events,
  } = useContractEvents({
    chainId,
    abi: vaultV2FactoryAbi,
    address: factoryV2 ? [factoryV2.address] : [],
    fromBlock: factoryV2?.fromBlock,
    reverseChronologicalOrder: true,
    eventName: "CreateVaultV2",
    strict: true,
    query: { enabled: chainId !== undefined && factoryV2 !== undefined },
  });

  // MARK: Merge v1 and v2 discovered vaults into a unified list
  const allDiscoveredVaults: DiscoveredVault[] = useMemo(
    () => [
      ...createMetaMorphoEvents.map((ev) => ({
        address: ev.args.metaMorpho,
        asset: ev.args.asset,
        version: "v1" as const,
      })),
      ...createVaultV2Events.map((ev) => ({
        address: ev.args.newVaultV2,
        asset: ev.args.asset,
        version: "v2" as const,
      })),
    ],
    [createMetaMorphoEvents, createVaultV2Events],
  );

  const isFetchingEvents = isFetchingCreateMetaMorphoEvents || isFetchingCreateVaultV2Events;

  // MARK: multicall user's `balanceOf` for every vault (ERC20, works on both v1 and v2)
  const { data: userShares, isFetching: isFetchingUserShares } = useReadContracts({
    contracts: allDiscoveredVaults.map(
      (vault) =>
        ({
          chainId,
          abi: erc20Abi,
          address: vault.address,
          functionName: "balanceOf",
          args: [userAddress ?? "0x"],
        }) as const,
    ),
    allowFailure: false,
    query: {
      staleTime: Infinity,
      gcTime: Infinity,
      refetchOnMount: "always",
      placeholderData: keepPreviousData,
      enabled:
        chainId !== undefined &&
        userAddress !== undefined &&
        // Wait to fetch so we don't get rate-limited.
        !isFetchingEvents,
    },
  });

  // MARK: Organize data fetched thus far
  const [vaultsPreamble, assets] = useMemo(() => {
    const args = allDiscoveredVaults
      .map((vault, idx) => ({ ...vault, userShares: userShares?.[idx] ?? 0n }))
      .filter((v) => v.userShares > 0n);
    const unique = Array.from(new Set(args.map((x) => x.asset)));
    return [args, unique];
  }, [allDiscoveredVaults, userShares]);

  // MARK: Fetch metadata for every ERC20 asset
  const { data: assetsInfo, isFetching: isFetchingAssetsInfo } = useReadContracts({
    contracts: assets
      .map((asset) => [
        { chainId, address: asset, abi: erc20Abi, functionName: "symbol" } as const,
        { chainId, address: asset, abi: erc20Abi, functionName: "decimals" } as const,
      ])
      .flat(),
    allowFailure: true,
    query: { staleTime: Infinity, gcTime: Infinity },
  });

  // MARK: Fetch metadata for every vault (v1: 7 fields, v2: 5 fields)
  const { data: vaultsInfo, isFetching: isFetchingVaultsInfo } = useReadContracts({
    contracts: vaultsPreamble
      .map((v) => {
        if (v.version === "v1") {
          return [
            { chainId, address: v.address, abi: metaMorphoAbi, functionName: "owner" } as const,
            { chainId, address: v.address, abi: metaMorphoAbi, functionName: "curator" } as const,
            { chainId, address: v.address, abi: metaMorphoAbi, functionName: "guardian" } as const,
            { chainId, address: v.address, abi: metaMorphoAbi, functionName: "timelock" } as const,
            { chainId, address: v.address, abi: metaMorphoAbi, functionName: "name" } as const,
            { chainId, address: v.address, abi: metaMorphoAbi, functionName: "totalAssets" } as const,
            { chainId, address: v.address, abi: metaMorphoAbi, functionName: "totalSupply" } as const,
          ];
        } else {
          // V2 vaults: no guardian(), no simple timelock()
          return [
            { chainId, address: v.address, abi: metaMorphoAbi, functionName: "owner" } as const,
            { chainId, address: v.address, abi: metaMorphoAbi, functionName: "curator" } as const,
            { chainId, address: v.address, abi: metaMorphoAbi, functionName: "name" } as const,
            { chainId, address: v.address, abi: metaMorphoAbi, functionName: "totalAssets" } as const,
            { chainId, address: v.address, abi: metaMorphoAbi, functionName: "totalSupply" } as const,
          ];
        }
      })
      .flat(),
    allowFailure: false,
    query: { staleTime: 10 * 60 * 1000, gcTime: Infinity, placeholderData: keepPreviousData },
  });

  const vaults = useMemo(() => {
    let offset = 0;
    const arr = vaultsPreamble.map((preamble) => {
      const assetIdx = assets.indexOf(preamble.asset);
      const symbol = assetIdx > -1 ? (assetsInfo?.[assetIdx * 2 + 0].result as string) : undefined;
      const decimals = assetIdx > -1 ? (assetsInfo?.[assetIdx * 2 + 1].result as number) : undefined;

      let info;
      if (vaultsInfo) {
        if (preamble.version === "v1") {
          info = {
            owner: vaultsInfo[offset + 0] as Address,
            curator: vaultsInfo[offset + 1] as Address,
            guardian: vaultsInfo[offset + 2] as Address,
            timelock: vaultsInfo[offset + 3] as bigint,
            name: vaultsInfo[offset + 4] as string,
            totalAssets: vaultsInfo[offset + 5] as bigint,
            totalSupply: vaultsInfo[offset + 6] as bigint,
            userShares: preamble.userShares,
          };
          offset += 7;
        } else {
          info = {
            owner: vaultsInfo[offset + 0] as Address,
            curator: vaultsInfo[offset + 1] as Address,
            guardian: undefined as Address | undefined,
            timelock: undefined as bigint | undefined,
            name: vaultsInfo[offset + 2] as string,
            totalAssets: vaultsInfo[offset + 3] as bigint,
            totalSupply: vaultsInfo[offset + 4] as bigint,
            userShares: preamble.userShares,
          };
          offset += 5;
        }
      }

      return {
        address: preamble.address,
        version: preamble.version,
        imageSrc: blo(preamble.address),
        info,
        asset: {
          address: preamble.asset,
          imageSrc: getTokenSymbolURI(symbol),
          symbol,
          decimals,
        } as Token,
      };
    });
    // Sort vaults so that ones with an open balance appear first
    arr.sort((a, b) => {
      if (!a.info?.userShares && !b.info?.userShares) return 0;
      if (!a.info?.userShares) return 1;
      if (!b.info?.userShares) return -1;
      return 0;
    });
    return arr;
  }, [vaultsPreamble, assets, assetsInfo, vaultsInfo]);

  const ffEvents = factoryV2 ? Math.min(ffCreateMetaMorphoEvents, ffCreateVaultV2Events) : ffCreateMetaMorphoEvents;

  let totalProgress = isFetchingEvents
    ? ffEvents
    : isFetchingUserShares
      ? 1
      : isFetchingAssetsInfo
        ? 2
        : isFetchingVaultsInfo
          ? 3
          : 4;
  if (!userAddress) totalProgress = 0;

  const progressCard = (
    <Card className="bg-primary h-min md:h-full">
      <CardContent className="flex h-full flex-col gap-2 p-6 text-xs font-light">
        <div className="flex justify-between">
          <span>Indexing vaults</span>
          {(ffEvents * 100).toFixed(2)}%
        </div>
        <Progress
          progressColor="bg-secondary-foreground"
          finalColor="bg-green-400"
          value={ffEvents * 100}
          className="bg-secondary"
        />
        <div className="flex justify-between">
          <i>Total Progress</i>
          {((totalProgress * 100) / 4).toFixed(2)}%
        </div>
        <Progress
          progressColor="bg-secondary-foreground"
          finalColor="bg-green-400"
          value={(totalProgress * 100) / 4}
          className="bg-secondary"
        />
      </CardContent>
    </Card>
  );

  return (
    <div className="flex min-h-screen flex-col px-2.5">
      {userAddress === undefined ? (
        <CtaCard
          className="flex w-full max-w-5xl flex-col gap-4 px-8 pb-14 pt-24 md:m-auto md:grid md:grid-cols-[50%_50%] md:px-0 md:pt-32 dark:bg-neutral-900"
          bigText="Earn on your terms"
          littleText="Connect wallet to get started"
          videoSrc={{
            mov: "https://cdn.morpho.org/v2/assets/videos/earn-animation.mov",
            webm: "https://cdn.morpho.org/v2/assets/videos/earn-animation.webm",
          }}
        />
      ) : isDev ? (
        <div className="flex w-full max-w-5xl flex-col gap-4 px-8 pb-14 pt-24 md:m-auto md:grid md:grid-cols-[40%_60%] md:px-0 md:pt-32 dark:bg-neutral-900">
          {progressCard}
          <RequestChart />
        </div>
      ) : (
        <div className="flex w-full max-w-5xl flex-col gap-4 px-8 pb-14 pt-24 md:m-auto md:px-0 md:pt-32 dark:bg-neutral-900">
          {progressCard}
        </div>
      )}
      <div className="bg-background dark:bg-background/30 flex grow justify-center rounded-t-xl">
        <div className="text-primary-foreground w-full max-w-5xl px-8 pb-32 pt-8">
          <Table className="border-separate border-spacing-y-3">
            <TableCaption>
              Showing vaults where you've deposited.
              <br />
              Click on a vault to manage your deposit.
            </TableCaption>
            <TableHeader className="bg-primary text-secondary-foreground">
              <TableRow>
                <TableHead className="rounded-l-lg pl-4 text-xs font-light">Vault</TableHead>
                <TableHead className="text-xs font-light">Asset</TableHead>
                <TableHead className="text-nowrap text-xs font-light">Total Supply</TableHead>
                <TableHead className="text-nowrap text-xs font-light">Balance</TableHead>
                <TableHead className="text-xs font-light">Curator</TableHead>
                <TableHead className="rounded-r-lg text-xs font-light">Timelock</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {vaults.map((vault) => (
                <Sheet key={vault.address}>
                  <SheetTrigger asChild>
                    <TableRow className="bg-primary">
                      <TableCell className="rounded-l-lg p-5">
                        <TokenTableCell
                          address={vault.address}
                          symbol={
                            vault.info?.name ? `${vault.info.name}${vault.version === "v2" ? " (V2)" : ""}` : undefined
                          }
                          imageSrc={vault.imageSrc}
                        />
                      </TableCell>
                      <TableCell>
                        <TokenTableCell {...vault.asset} />
                      </TableCell>
                      <TableCell>
                        {vault.info?.totalAssets && vault.asset.decimals
                          ? formatBalanceWithSymbol(
                              vault.info.totalAssets,
                              vault.asset.decimals,
                              vault.asset.symbol,
                              5,
                              true,
                            )
                          : "－"}
                      </TableCell>
                      <TableCell>
                        {vault.info && vault.asset.decimals
                          ? formatBalanceWithSymbol(
                              (vault.info.userShares * vault.info.totalAssets) / vault.info.totalSupply,
                              vault.asset.decimals,
                              vault.asset.symbol,
                              5,
                              true,
                            )
                          : "－"}
                      </TableCell>
                      <TableCell>{vault.info?.owner ? abbreviateAddress(vault.info.owner) : "－"}</TableCell>
                      <TableCell className="rounded-r-lg">
                        {vault.info?.timelock !== undefined
                          ? humanizeDuration(Number(vault.info.timelock) * 1000)
                          : vault.version === "v2"
                            ? "Per-selector"
                            : "－"}
                      </TableCell>
                    </TableRow>
                  </SheetTrigger>
                  <EarnSheetContent vaultAddress={vault.address} asset={vault.asset} version={vault.version} />
                </Sheet>
              ))}
            </TableBody>
          </Table>
        </div>
      </div>
    </div>
  );
}
