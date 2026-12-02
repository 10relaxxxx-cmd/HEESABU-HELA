INSERT INTO plans
  (name, description, monthly_price_kes, max_users, max_branches, storage_mb, support_level, sort_order, features)
VALUES
  ('Mwananchi Starter', 'For small shops getting started', 280, 1, 1, 1024, 'email', 1,
   '["Cash na M-Pesa sales recording","Product management","Stock tracking","Digital receipts","Basic reports"]'),
  ('Mwananchi Standard', 'For growing shops with credit and suppliers', 480, 1, 1, 2048, 'email', 2,
   '["Kila kitu cha Starter","Customer management","Credit sales","Supplier management","Expenses tracking","Advanced reports"]'),
  ('Mwananchi Business', 'For multi-staff, multi-branch operations', 720, 5, 2, 5120, 'chat', 3,
   '["Kila kitu cha Standard","Multiple employees","Employee permissions","Stock transfers","Multiple branches (limited)","Business performance reports"]'),
  ('Mwananchi Premium', 'For chains that need it all', 1000, 999, 999, 50000, 'dedicated', 4,
   '["Multiple branches","Advanced management","Consolidated reports","Priority support","Advanced analytics"]')
ON DUPLICATE KEY UPDATE id = id;
