-- Sessão AUTHORIZED de uma venda já concluída não pode reservar a máquina.
-- No Posto 44 a Lavadora 02 ficou bloqueada depois do PIX das 16:02,
-- mesmo com a transação completed e a máquina available.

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
      AND ps.state IN (
        'CREATED', 'PAYMENT_PENDING', 'AUTHORIZED', 'CAPTURED', 'APPROVED',
        'RECONCILIATION_PENDING', 'RELEASE_PENDING'
      )
      AND t.status IN ('pending', 'processing')
      AND ps.created_at >= now() - interval '45 minutes'
  );
$$;

UPDATE public.payment_sessions ps
SET state = 'RELEASED', updated_at = now()
FROM public.transactions t
WHERE t.id = ps.transaction_id
  AND ps.machine_id = '0089144f-2f4a-41c7-9fa3-617b4690bd6b'::uuid
  AND t.status = 'completed'
  AND ps.state IN ('AUTHORIZED', 'PAYMENT_PENDING', 'RELEASE_PENDING', 'APPROVED', 'CAPTURED');
