import * as vscode from 'vscode'
import { MapController, SidebarProvider, VIEW_ID } from './Sidebar'

export function activate(context: vscode.ExtensionContext) {
  const log = vscode.window.createOutputChannel('Glasspipe', { log: true })
  const controller = new MapController(context, log)
  context.subscriptions.push(
    log,
    controller,
    vscode.window.registerWebviewViewProvider(VIEW_ID, new SidebarProvider(controller)),
    vscode.commands.registerCommand('glasspipe.open', () => controller.openInBrowser()),
    vscode.commands.registerCommand('glasspipe.refresh', () => controller.sync(true)),
    vscode.commands.registerCommand('glasspipe.selectFolder', () => controller.selectFolder()),
  )
}

// Closing the window releases this window's sockets only; the shared daemon keeps running.
export function deactivate() {}
