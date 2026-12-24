import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import tseslint from 'typescript-eslint'
import { defineConfig, globalIgnores } from 'eslint/config'

export default defineConfig([
  globalIgnores(['dist']),
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      js.configs.recommended,
      tseslint.configs.recommended,
      reactHooks.configs.flat.recommended,
      reactRefresh.configs.vite,
    ],
    languageOptions: {
      ecmaVersion: 2020,
      globals: globals.browser,
    },
    rules: {
      // Dialog/form reset pattern (useEffect + isOpen guard) is intentional
      'react-hooks/set-state-in-effect': 'off',
      // React Compiler compatibility warning for TanStack Virtual — library limitation
      'react-hooks/incompatible-library': 'off',
      // Utility functions co-located with components (parseToISO, deriveName, badgeVariants, etc.)
      'react-refresh/only-export-components': 'off',
      // D3 simulation node mutation is standard D3 practice
      'react-hooks/immutability': 'off',
    },
  },
  {
    // Pages fill the top bar only through PageShell's props (SPECIFICATION.md §6.2.2 Page
    // anatomy): the top bar's slot is private to the layout (and the root route, which
    // mounts its provider).
    files: ['**/*.{ts,tsx}'],
    ignores: ['src/shared/components/layout/**', 'src/routes/__root.tsx'],
    rules: {
      'no-restricted-imports': ['error', {
        patterns: [{
          group: ['**/layout/TopBarSlot', '**/layout/TopBarSlot.tsx'],
          message: 'Only TopBar and PageShell use the top bar slot. Pass title, back, toolbar and actions to PageShell instead.',
        }],
      }],
    },
  },
])
