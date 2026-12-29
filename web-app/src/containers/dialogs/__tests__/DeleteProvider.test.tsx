/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom'

const h = vi.hoisted(() => ({
  deleteProvider: vi.fn(),
  deleteProviderKeys: vi.fn(),
  invoke: vi.fn(),
  navigate: vi.fn(),
  removeFavorite: vi.fn(),
  toastSuccess: vi.fn(),
}))

vi.mock('@/components/ui/button', () => ({
  Button: ({ children, ...props }: any) => <button {...props}>{children}</button>,
}))

vi.mock('@/components/ui/dialog', () => ({
  Dialog: ({ children }: any) => <div>{children}</div>,
  DialogTrigger: ({ children }: any) => <div>{children}</div>,
  DialogContent: ({ children }: any) => <div>{children}</div>,
  DialogHeader: ({ children }: any) => <div>{children}</div>,
  DialogFooter: ({ children }: any) => <div>{children}</div>,
  DialogTitle: ({ children }: any) => <div>{children}</div>,
  DialogDescription: ({ children }: any) => <div>{children}</div>,
  DialogClose: ({ children }: any) => <div>{children}</div>,
}))

vi.mock('../Card', () => ({
  CardItem: ({ actions }: any) => <div>{actions}</div>,
}))

vi.mock('@janhq/core', () => ({
  EngineManager: { instance: () => ({ get: () => undefined }) },
}))

vi.mock('@/hooks/useModelProvider', () => ({
  useModelProvider: () => ({
    deleteProvider: h.deleteProvider,
    providers: [{ provider: 'openai' }],
  }),
}))

vi.mock('@/hooks/useServiceHub', () => ({
  useServiceHub: () => ({
    providers: () => ({ deleteProviderKeys: h.deleteProviderKeys }),
    core: () => ({ invoke: h.invoke }),
  }),
}))

vi.mock('@/hooks/useFavoriteModel', () => ({
  useFavoriteModel: () => ({
    favoriteModels: [],
    removeFavorite: h.removeFavorite,
  }),
}))

vi.mock('@tanstack/react-router', () => ({
  useRouter: () => ({ navigate: h.navigate }),
}))

vi.mock('@/constants/routes', () => ({
  route: { settings: { providers: '/settings/providers' } },
}))

vi.mock('@/constants/providers', () => ({
  predefinedProviders: [],
}))

vi.mock('@/i18n/react-i18next-compat', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}))

vi.mock('sonner', () => ({
  toast: { success: (...a: any[]) => h.toastSuccess(...a) },
}))

import DeleteProvider from '../DeleteProvider'

const provider = { provider: 'my-gateway', models: [] } as any

beforeEach(() => {
  vi.clearAllMocks()
  h.deleteProviderKeys.mockResolvedValue(undefined)
  h.invoke.mockResolvedValue(undefined)
})

describe('DeleteProvider', () => {
  it('deletes the stored keys and the separate custom-header secret', async () => {
    render(<DeleteProvider provider={provider} />)

    const deleteButtons = screen.getAllByRole('button', {
      name: 'providers:deleteProvider.delete',
    })
    fireEvent.click(deleteButtons[deleteButtons.length - 1])

    await waitFor(() => expect(h.deleteProvider).toHaveBeenCalledWith('my-gateway'))
    expect(h.deleteProviderKeys).toHaveBeenCalledWith('my-gateway')
    // Clearing an API key leaves this record alone, so removing the provider
    // has to delete it explicitly.
    await waitFor(() =>
      expect(h.invoke).toHaveBeenCalledWith('set_secret', {
        key: 'provider-custom-headers:my-gateway',
        value: '',
      })
    )
  })

  it('still finishes when deleting the header secret fails', async () => {
    h.invoke.mockRejectedValue(new Error('keyring down'))
    render(<DeleteProvider provider={provider} />)

    const deleteButtons = screen.getAllByRole('button', {
      name: 'providers:deleteProvider.delete',
    })
    fireEvent.click(deleteButtons[deleteButtons.length - 1])

    await waitFor(() => expect(h.toastSuccess).toHaveBeenCalled())
  })
})
