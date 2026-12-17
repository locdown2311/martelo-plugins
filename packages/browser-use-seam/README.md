# @martelo/dsh-browser-use-seam

Costura `ctx.browserUse` vendorizada: registro exclusivo de provedor
nomeado para a capacidade browser-use do DeepSeek Harness (`dsh`).

**Por que vendorizada:** o perfil web padrão do dsh não monta a costura, e
a versão publicada de `@deepseek-ai/dsh-browser-use` no registro
(0.1.6-alpha.1) é incompatível com o DSH 0.3.0-rc.3. Esta é uma
implementação própria mínima do mesmo contrato (lido em
`packages/browser-use` do DeepSeek Harness, licença MIT — origem citada),
sem nenhuma dependência externa: instala só com o que está no Git.

Contrato: `ctx.browserUse.register(nome)` reserva o único slot de
provedor (segundo registro falha, mesmo com o mesmo nome) e devolve o
disposer que libera o slot; `ctx.browserUse.providerName` diz quem está
registrado. O bundle `martelo-plugins` monta esta costura antes do
`@martelo/dsh-browser-interno`; monte-a também antes de qualquer outro
provedor browser-use.

Licença MIT.
