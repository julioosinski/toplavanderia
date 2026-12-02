-- Posto 44 (02/12/2026): débito ficou PAYMENT_PENDING ~30 min sem cielo_payment_id.
-- PIX já expira em 8 min; cartão/débito/crédito passam a 10 min (antes 30 via cron).

CREATE OR REPLACE FUNCTION public.expire_stale_payment_sessions(_max_age_minutes integer DEFAULT 10)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _n integer := 0;
  _row RECORD;
  _pix_age interval := interval '8 minutes';
  _card_age interval := interval '10 minutes';
  _other_age interval := make_interval(mins => GREATEST(_max_age_minutes, 5));
BEGIN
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
  'Expira sessões sem autorização: PIX 8 min; cartão/débito/crédito 10 min; demais _max_age_minutes (mín. 5).';