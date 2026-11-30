-- Presentation preference only. Existing betting records are untouched.
ALTER TABLE public.profiles
  ADD COLUMN display_unit text
  CONSTRAINT profiles_display_unit_check CHECK (display_unit IN ('u', '$', '£', '€'));

COMMENT ON COLUMN public.profiles.display_unit IS
  'Owner display currency; null until an existing browser preference is synced. Labels only, no amount conversion.';
