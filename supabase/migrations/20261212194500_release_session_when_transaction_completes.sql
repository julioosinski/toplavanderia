-- Quando a venda é concluída, a sessão sai dos estados que reservam a máquina.
-- O totem marca a transação como completed sem atualizar a sessão; ela ficava
-- AUTHORIZED e o próximo pagamento era recusado por até 45 minutos.

CREATE OR REPLACE FUNCTION public.release_payment_session_when_transaction_completes()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.status = 'completed' AND OLD.status IS DISTINCT FROM 'completed' THEN
    UPDATE public.payment_sessions
    SET
      state = 'RELEASED',
      released_at = COALESCE(released_at, now()),
      updated_at = now()
    WHERE transaction_id = NEW.id
      AND state IN (
        'CREATED', 'PAYMENT_PENDING', 'AUTHORIZED', 'CAPTURED', 'APPROVED',
        'RECONCILIATION_PENDING', 'RELEASE_PENDING'
      );
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_release_payment_session_on_complete ON public.transactions;
CREATE TRIGGER trg_release_payment_session_on_complete
  AFTER UPDATE OF status ON public.transactions
  FOR EACH ROW
  EXECUTE FUNCTION public.release_payment_session_when_transaction_completes();

CREATE OR REPLACE FUNCTION public.complete_totem_transaction_by_id(
  _transaction_id uuid,
  _payment_method text DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF _transaction_id IS NULL THEN
    RETURN false;
  END IF;

  UPDATE public.transactions
  SET
    status = 'completed',
    payment_method = COALESCE(NULLIF(_payment_method, ''), payment_method),
    completed_at = COALESCE(completed_at, now()),
    updated_at = now()
  WHERE id = _transaction_id
    AND status = 'pending';

  UPDATE public.payment_sessions
  SET
    state = 'RELEASED',
    released_at = COALESCE(released_at, now()),
    updated_at = now()
  WHERE transaction_id = _transaction_id
    AND state IN (
      'CREATED', 'PAYMENT_PENDING', 'AUTHORIZED', 'CAPTURED', 'APPROVED',
      'RECONCILIATION_PENDING', 'RELEASE_PENDING'
    );

  RETURN FOUND;
END;
$$;

GRANT EXECUTE ON FUNCTION public.complete_totem_transaction_by_id(uuid, text)
  TO anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.expire_stale_payment_sessions(_max_age_minutes integer DEFAULT 3)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _n integer := 0;
  _row RECORD;
  _pix_age interval := interval '8 minutes';
  _card_age interval := interval '3 minutes';
  _other_age interval := make_interval(mins => GREATEST(_max_age_minutes, 3));
BEGIN
  -- Venda já concluída não pode continuar como pagamento em andamento.
  UPDATE public.payment_sessions ps
  SET
    state = 'RELEASED',
    released_at = COALESCE(ps.released_at, now()),
    updated_at = now()
  FROM public.transactions t
  WHERE t.id = ps.transaction_id
    AND t.status = 'completed'
    AND ps.state IN (
      'CREATED', 'PAYMENT_PENDING', 'AUTHORIZED', 'CAPTURED', 'APPROVED',
      'RECONCILIATION_PENDING', 'RELEASE_PENDING'
    );

  FOR _row IN
    SELECT ps.id, ps.transaction_id, ps.payment_method, t.payment_method AS tx_method
    FROM public.payment_sessions ps
    JOIN public.transactions t ON t.id = ps.transaction_id
    WHERE ps.state IN ('CREATED', 'PAYMENT_PENDING')
      AND t.status = 'pending'
      AND COALESCE((t.metadata->>'payment_authorized')::boolean, false) = false
      AND ps.created_at <= now() - CASE
        WHEN lower(coalesce(ps.payment_method, t.payment_method, '')) = 'pix'
          THEN _pix_age
        WHEN lower(coalesce(ps.payment_method, t.payment_method, '')) IN (
          'credit', 'debit', 'card', 'credito', 'debito', 'cartao'
        )
          THEN _card_age
        ELSE _other_age
      END
  LOOP
    UPDATE public.payment_sessions
    SET state = 'EXPIRED', updated_at = now()
    WHERE id = _row.id;

    PERFORM public.cancel_totem_transaction_by_id(_row.transaction_id);
    _n := _n + 1;
  END LOOP;

  RETURN _n;
END;
$$;

COMMENT ON FUNCTION public.expire_stale_payment_sessions(integer) IS
  'Libera sessão de venda já concluída. Expira sessão sem autorização: PIX 8 min; cartão 3 min.';
