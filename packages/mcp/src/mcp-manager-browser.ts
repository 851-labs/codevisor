import type { BrowserPreviewSubscription, BrowserPreviewViewer } from "@codevisor/automation"

import { makeGatewayUploads } from "./mcp-gateway-uploads.js"
import type { McpManagerCore } from "./mcp-manager-core.js"
import type { McpManager } from "./mcp-manager-types.js"

export type McpBrowserOperations = Pick<
  McpManager,
  | "acceptBrowserExtension"
  | "acceptBrowserNativeHost"
  | "acceptBrowserHost"
  | "answerQuestion"
  | "browserConfiguration"
  | "browserExtensionArchive"
  | "browserExtensionIcon"
  | "openBrowserExtensionFolder"
  | "openBrowserExtensionInstaller"
  | "openBrowserExtensionWebStore"
  | "openBrowserExtensionsPage"
  | "readUploadFiles"
  | "setBaseUrl"
  | "subscribeAutomationUse"
  | "subscribeBrowserPreview"
>

const unavailablePreview = (viewer: BrowserPreviewViewer): BrowserPreviewSubscription => {
  viewer.status({ state: "inactive", title: "", url: "" })
  return { watch: () => undefined, unwatch: () => undefined, close: () => undefined }
}

export const makeMcpBrowserOperations = (core: McpManagerCore): McpBrowserOperations => {
  const { automationUse, browserProvider, browserSetupBroker, extensionFlowSupported, state } = core

  const browserConfiguration: McpManager["browserConfiguration"] = async () => {
    const status = browserProvider.status()
    if (!status.extensionConnected) core.config.tellBrowsers?.()
    return {
      chromeAvailable: status.chromeAvailable,
      chromeConnected: status.extensionConnected,
      managedAvailable: status.backend !== "missing",
      extensionFlowSupported,
      extensionSetupMode: status.extensionSetupMode,
      unpackedExtensionInstalled: status.unpackedExtensionInstalled ?? false,
      ...(status.developmentExtensionPath === undefined
        ? {}
        : { developmentExtensionPath: status.developmentExtensionPath })
    }
  }

  return {
    setBaseUrl: (url) => {
      const parsed = new URL(url)
      state.gatewayBaseUrl = `${parsed.protocol}//127.0.0.1:${parsed.port}`
      state.oauthBaseUrl = state.gatewayBaseUrl
      browserProvider.configureExtensionRelay(state.gatewayBaseUrl)
    },
    answerQuestion: (sessionId, questionId, answer) =>
      browserSetupBroker.answerQuestion(sessionId, questionId, answer),
    acceptBrowserExtension: (socket) => browserProvider.acceptExtensionConnection(socket),
    acceptBrowserNativeHost: (socket) => browserProvider.acceptNativeHostConnection(socket),
    acceptBrowserHost: (socket) => browserProvider.acceptBrowserHost(socket),
    browserConfiguration,
    readUploadFiles: makeGatewayUploads(core.config, core.selfMachine).readForMachine,
    openBrowserExtensionInstaller: async () => {
      await browserProvider.openDevelopmentExtensionInstaller()
      return browserConfiguration()
    },
    openBrowserExtensionFolder: async () => {
      await browserProvider.openDevelopmentExtensionFolder()
      return browserConfiguration()
    },
    openBrowserExtensionsPage: async () => {
      await browserProvider.openDevelopmentExtensionPage()
      return browserConfiguration()
    },
    openBrowserExtensionWebStore: async () => {
      await browserProvider.openExtensionWebStore()
      return browserConfiguration()
    },
    subscribeBrowserPreview: (sessionId, viewer) =>
      browserProvider.subscribePreview?.(sessionId, viewer) ?? unavailablePreview(viewer),
    subscribeAutomationUse: automationUse.subscribe,
    browserExtensionArchive: () => browserProvider.extensionArchivePath(),
    browserExtensionIcon: () => browserProvider.extensionIconPath()
  }
}
