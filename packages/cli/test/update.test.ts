import { describe, expect, test } from 'bun:test'
import { compareVersions, detectInstaller } from '../src/update.js'

describe('compareVersions', () => {
  test('orders releases', () => {
    expect(compareVersions('0.0.1', '0.0.2')).toBe(-1)
    expect(compareVersions('0.1.0', '0.0.9')).toBe(1)
    expect(compareVersions('1.2.3', '1.2.3')).toBe(0)
    expect(compareVersions('v1.2.3', '1.2.3')).toBe(0)
  })

  test('a release is newer than its prerelease', () => {
    expect(compareVersions('1.0.0', '1.0.0-beta.1')).toBe(1)
    expect(compareVersions('1.0.0-beta.1', '1.0.0-beta.2')).toBe(-1)
  })
})

describe('detectInstaller', () => {
  const identity = (path: string) => path
  const noGit = () => false
  const withGit = () => true

  test('bun global installs', () => {
    expect(
      detectInstaller({
        binPath: '/home/me/.bun/install/global/node_modules/oh-my-fibona/dist/cli.js',
        realpath: identity,
        exists: noGit,
        env: {},
      }),
    ).toBe('bun')
    expect(
      detectInstaller({
        binPath: '/custom/bun/install/global/node_modules/oh-my-fibona/dist/cli.js',
        realpath: identity,
        exists: noGit,
        env: {},
      }),
    ).toBe('bun')
  })

  test('npm global installs', () => {
    expect(
      detectInstaller({
        binPath: '/usr/local/lib/node_modules/oh-my-fibona/dist/cli.js',
        realpath: identity,
        exists: noGit,
        env: {},
      }),
    ).toBe('npm')
  })

  test('a linked checkout is left alone', () => {
    expect(
      detectInstaller({
        binPath: '/work/oh-my-fibona/packages/cli/dist/cli.js',
        realpath: identity,
        exists: withGit,
        env: {},
      }),
    ).toBe('dev')
  })

  test('unknown paths are unknown', () => {
    expect(
      detectInstaller({
        binPath: '/tmp/random/fibona',
        realpath: identity,
        exists: noGit,
        env: {},
      }),
    ).toBe('unknown')
  })
})
