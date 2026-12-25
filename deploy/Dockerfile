# Personal Overleaf image: the official Community Edition release, plus
#   - a full TeX Live, so that packages do not have to be installed by hand
#   - the google-login module from this repository
#
# Build from the root of the repository:
#   docker build -f deploy/Dockerfile -t overleaf-personal .

# On ARM, first build deploy/base-arm64.Dockerfile and pass its tag as BASE_IMAGE.
# When changing the version, change it in both files.
# Release notes: https://docs.overleaf.com/on-premises/release-notes
ARG BASE_IMAGE=sharelatex/sharelatex:6.4.2
FROM $BASE_IMAGE

# Mirrors are sometimes caught half-updated, and tlmgr then rightly refuses their
# files, so there are several to fall back to.
#
# Packages can only be added from the same yearly release as the TeX Live in the
# base image (2026). Once TeX Live 2027 is out, either move to a newer base image
# or build with
#   --build-arg TEXLIVE_MIRRORS=https://ftp.math.utah.edu/pub/tex/historic/systems/texlive/2026/tlnet-final
ARG TEXLIVE_MIRRORS="https://mirror.ox.ac.uk/sites/ctan.org/systems/texlive/tlnet https://ftp.math.utah.edu/pub/ctan/tex-archive/systems/texlive/tlnet https://ctan.math.illinois.edu/systems/texlive/tlnet"
ARG TEXLIVE_SCHEME=scheme-full
RUN for mirror in $TEXLIVE_MIRRORS; do \
    tlmgr option repository "$mirror" \
      && tlmgr update --self \
      && tlmgr install "$TEXLIVE_SCHEME" \
      && tlmgr path add \
      && exit 0; \
    echo "Installing from $mirror failed"; \
  done; \
  exit 1

COPY services/web/modules/google-login/index.mjs /overleaf/services/web/modules/google-login/
COPY services/web/modules/google-login/app /overleaf/services/web/modules/google-login/app
COPY deploy/install-module.mjs /tmp/install-module.mjs
RUN cd /overleaf/services/web \
  && node /tmp/install-module.mjs /overleaf/services/web \
  && node app/src/infrastructure/Views.mjs \
  && rm /tmp/install-module.mjs
