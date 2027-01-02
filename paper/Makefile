TECTONIC ?= tectonic
LATEXMK  ?= latexmk
TARGET   := main

.PHONY: all clean series framework

# Tectonic is preferred where it is installed because it needs no separate
# TeX Live tree; otherwise fall back to a normal latexmk build.
all:
	@if command -v $(TECTONIC) >/dev/null 2>&1; then \
		echo "building with $(TECTONIC)"; \
		$(TECTONIC) $(TARGET).tex; \
	else \
		echo "building with $(LATEXMK)"; \
		$(LATEXMK) -pdf $(TARGET).tex; \
	fi

series: framework.pdf earth-observation.pdf bounded-agents.pdf

framework: framework.pdf

framework.pdf: framework.tex assets/logo-cover.png assets/orcid-icon.png \
               assets/solana-logomark.png assets/solana-logomark-white.png \
               assets/eineva-labs-lockup.png
	$(TECTONIC) $<

%.pdf: %.tex series.sty
	$(TECTONIC) $<

clean:
	rm -f $(TARGET).aux $(TARGET).bbl $(TARGET).blg $(TARGET).log \
	      $(TARGET).out $(TARGET).toc $(TARGET).fls $(TARGET).fdb_latexmk \
	      $(TARGET).synctex.gz
