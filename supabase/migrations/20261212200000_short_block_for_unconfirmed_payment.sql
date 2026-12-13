-- PIX cobrado na maquininha sem callback deixa a sessão PAYMENT_PENDING e a
-- transação pending. Isso bloqueava a máquina por 45 minutos, mesmo depois
-- da liberação manual. Sessão sem autorização só reserva a janela curta
-- (PIX 8 min, cartão 3 min) e deixa de reservar se já houve liberação manual.

CREATE OR REPLACE FUNCTION public._payment_session_blocks_machine(_machine_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.payment_sessions ps
    JOIN public.transactions t ON t.id = ps.transaction_id
    WHERE ps.machine_id = _machine_id
      AND t.status IN ('pending', 'processing')
      AND NOT EXISTS (
        SELECT 1
        FROM public.transactions later
        WHERE later.machine_id = ps.machine_id
          AND later.payment_method = 'manual_release'
          AND later.status = 'completed'
          AND later.created_at > ps.created_at
      )
      AND (
        (
          ps.state IN ('AUTHORIZED', 'CAPTURED', 'APPROVED', 'RELEASE_PENDING', 'RECONCILIATION_PENDING')
          AND ps.created_at >= now() - interval '45 minutes'
        )
        OR (
          ps.state IN ('CREATED', 'PAYMENT_PENDING')
          AND COALESCE((t.metadata->>'payment_authorized')::boolean, false) = false
          AND ps.created_at >= now() - CASE
            WHEN lower(coalesce(ps.payment_method, t.payment_method, '')) = 'pix'
              THEN interval '8 minutes'
            ELSE interval '3 minutes'
          END
        )
      )
  );
$$;

SELECT public.cancel_totem_transaction_by_id('bc83e1c9-7cb8-45fb-9a85-6c3181dfa3e6'::uuid);
