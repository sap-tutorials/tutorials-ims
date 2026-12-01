import githubTokens from './github-app-token.cjs'
import { resolveSecret, withResolvedSecret } from './secret-resolver.js'

export const { resolveImageGithubToken } = githubTokens.createGithubTokenResolver({ resolveSecret, withResolvedSecret })
export const invalidateInstallationToken = githubTokens.invalidateInstallationToken
