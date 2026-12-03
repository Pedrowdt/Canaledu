# Banco de dados — Peças e Programas

## O que é

O cadastro de **Peças e Programas** deixou de viver em um único campo JSONB e passou
a ter tabelas relacionais próprias, que são a **fonte da verdade** do sistema e
**alimentam automaticamente a confecção de roteiros**.

```
pecas ─┐
       ├─► triggers de espelho ─► shared_data.pecas / .programas (JSONB legado)
programas ─┘                          │
                                      └─► tela de roteiro (app.js / roteiroBuilder)
```

Assim, tudo que é cadastrado aparece no roteiro sem nenhuma etapa manual, e o código
antigo que lia `shared_data` continua funcionando.

## Como aplicar (Supabase → SQL Editor → New query → Run)

1. `001_pecas_programas.sql` — cria tabelas, tipos, índices, GRANTs, RLS, views,
   a função de elegibilidade e os triggers de espelho. É **idempotente**.
2. `002_migrar_shared_data.sql` — importa o que já existe em `shared_data`
   (JSONB) para as tabelas novas. Roda dentro de uma transação e pode ser
   reexecutado sem duplicar (upsert por `code`).
3. `003_consistencia.sql` — `row_version` (optimistic locking) e gravação por
   delta com detecção de conflito. Ver CONSISTENCIA.md.
4. `004_activity_log.sql` — cria `public.activity_log`, usada por
   `canal-log.js` (`CanalLog`) para registrar o que a equipe faz nas duas
   telas (peças/programas salvos, sincronizações adiadas, erros não
   tratados...). Opcional: sem ela o log continua funcionando só em
   console + `localStorage` (best-effort, nunca bloqueia a ação do usuário).
5. `005_log_atividades.sql` — evolução de `004_activity_log.sql` (tabela
   `log_atividades`, mesma finalidade).
6. `006_pecas_one_way.sql` — fluxo de mão única: só a tela "Peças e
   Programas" pode gravar em `pecas`/`programas` (REVOKE + RLS + trigger de
   escopo). O Roteiro passa a ser somente leitura no banco.
7. `004_autenticacao.sql` — revoga qualquer privilégio residual do papel
   `anon` nas tabelas de cadastro, log e espelho legado. Reexecutável a
   qualquer momento (todo `REVOKE` é seguro mesmo que o privilégio já não
   exista). Numerado como "004" porque foi planejado antes de
   `004_activity_log.sql`/`005_log_atividades.sql` existirem — a ordem de
   aplicação não importa entre este e os dois de log, mas aplique depois de
   `001`/`003`/`006` (precisa que `pecas`/`programas` já existam).
8. `007_funcao_peca.sql` — Fase 1 do MVP de consolidação do cadastro (ver
   `MVP-CADASTRO.md` na raiz): adiciona `pecas.funcao`/
   `pecas.programa_relacionado` (substituem, de forma incremental, as
   listas `VH_SEGUIR_MAP`/`VH_ASSISTINDO_MAP` hardcoded em `app.js`) e
   `programas.programa_titulo`/`temporada`/`episodio`/`bloco`. Aditiva —
   toda peça/programa existente fica com os campos novos em `NULL`,
   comportamento idêntico ao anterior à migração. Aplique depois de `006`
   (redefine `fn_salvar_pecas`/`fn_salvar_programas`/`v_pecas_roteiro`/
   `v_programas_roteiro` para reconhecer os campos novos).

9. `023_gerenciar_tipos_categorias_pecas.sql` — painel "Types e Categorias" do
   módulo Peças e Programas: tabela `categorias_pecas` (categorias adicionais por
   emissora) e RPCs `fn_tipo_peca_*`/`fn_categoria_peca_*` (criar/editar/excluir,
   só admin da emissora; exclusão bloqueada se o item estiver em uso). Criar uma
   categoria faz `ALTER TYPE peca_categoria ADD VALUE` (aditivo e irreversível).
   Aplique depois de `010`/`020`/`022`.

10. `024_espelho_shared_data_uma_vez_por_transacao.sql` — corrige `statement timeout`
   ao salvar lotes: o espelho em `shared_data` passava a rodar uma vez por item
   gravado; agora roda uma única vez por transação e só para o Canal Educação.
   Aplique depois de `013`/`023`. Não altera `fn_salvar_*`.

11. `025_categoria_por_emissora_e_grade_publicada.sql` — (a) trigger em `pecas`
   que só aceita categoria padrão do sistema ou cadastrada em `categorias_pecas`
   da mesma emissora; categoria de outra emissora vira `OUTROS` (peças legadas
   que ninguém editou não mudam). (b) cria `user_data.grade_publicada`, usada
   pelo "Salvar e Publicar" do Editor de Grade. Aditivo e idempotente.
   Aplique depois de `023`/`024`.
12. `026_seguranca_isolamento_emissoras.sql` — (a) `fn_admin_atualizar_emissora`
   recusa cor fora do formato hexadecimal e logo que não comece com `http(s)://`,
   e devolve o que ficou gravado; (b) cria `emissora_regras` (regras do Roteiro
   por emissora, com RLS por vínculo); o Canal Educação continua em
   `shared_data.regras`; (c) `shared_data` passa a exigir vínculo com o Canal
   Educação (ou superadmin) para ler/gravar. Aditivo e idempotente.
   Aplique depois de `025`.
13. `027_grade_compartilhada_por_emissora.sql` — Grade Semanal única por
   emissora: `grade_semanal` (uma linha por emissora + semana, com blocos e
   publicação) e `grade_estado_emissora` (filas e cursores). `versao` com
   controle otimista: salvar a partir de uma versão antiga é recusado com
   `conflito_versao` e a tela pergunta se deve sobrescrever. RLS por vínculo;
   excluir semana só admin da emissora. `user_data` continua sendo gravado.
   Aditivo e idempotente. Aplique depois de `026`.

Nada precisa ser apagado: `shared_data` continua existindo como espelho.

## Estrutura

**`pecas`** — `code` (único), `descricao`, `tempo` (`HH:MM:SS` validado),
`midia`, `type`, `categoria` (enum), `validade` (data), `dias` (`{seg,ter,...}`),
`h_ini`/`h_fim` (janela horária `HH:MM`), `freq`, `obs`,
`posicao` (enum — preenchido = peça fixa), `ordem`, `ativo`, auditoria
(`created_by`, `updated_by`, `created_at`, `updated_at`).

**`programas`** — `code` (único), `descricao`, `tempo`, `midia`, `type`,
`assinatura` (faixa: infantil/jovem/adulto), `ativo`, auditoria.

## Regras de negócio no banco

`fn_pecas_elegiveis(dow, hora, data_ref)` devolve só as peças válidas para um
dia/horário, aplicando: validade não expirada, dia da semana permitido
(vazio = todos) e janela horária (inclusive janelas que viram a meia-noite,
ex.: 22:00→02:00). É a mesma regra implementada em `src/core/pecasCatalog.js`,
para que back-end e front-end nunca divirjam.

## Segurança

RLS habilitada nas duas tabelas. A equipe **autenticada** lê e grava; o papel
anônimo não recebe nenhum GRANT (reforçado explicitamente em
`004_autenticacao.sql`). As funções de espelho são `security definer`
com `search_path` fixo.

## Testes

```bash
npm test        # regras de catálogo, roteiro, normalização e repositório
npm run test:db # aplica 001 a 007 em um Postgres real (WASM) e valida os triggers
```

`npm run test:db` verifica: aplicação de todos os scripts em ordem, migração
do JSONB legado, enum desconhecido caindo em `OUTROS`, espelho após
insert/update/delete, `updated_at` automático, elegibilidade por dia/hora/
validade, idempotência, `check` de formato de tempo, unicidade de `code`, o
fluxo de mão única bloqueando escrita fora de `fn_salvar_*`, e os campos
estruturados de `funcao`/`programa_relacionado`/`programa_titulo` (Fase 1
do MVP de cadastro).

## ⚠️ Depois de aplicar `006`/`007` em produção: recarregue o cache do PostgREST

**Incidente real, 2026-09-04:** `006_pecas_one_way.sql` e `007_funcao_peca.sql`
redefinem `fn_salvar_pecas`/`fn_salvar_programas` (`create or replace
function`). Isso já existia no banco corretamente, mas o app passou a
receber `PGRST202` ("could not find the function") como se as migrações
nunca tivessem rodado — o **cache de schema do PostgREST** (a Data API do
Supabase) não tinha sido avisado da mudança, e não recarrega sozinho na
hora em todos os casos.

Os dois arquivos já terminam com `notify pgrst, 'reload schema';` — se
mesmo assim o erro aparecer depois de aplicar uma migração que mexe em
função/view, force manualmente:
1. SQL Editor do Supabase: `select pg_notify('pgrst', 'reload schema');`
2. Se não resolver, **Project Settings → General → Restart project** (mais
   lento, mas garantido).

`tests/unit/notifyPgrstSchemaReload.test.mjs` trava esse `notify` nas
migrações que redefinem `fn_salvar_*`, para o próximo reset de banco não
cair na mesma pegadinha.
