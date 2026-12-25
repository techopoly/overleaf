# Personal Overleaf image: the official Community Edition release, plus
#   - a full TeX Live, so that packages do not have to be installed by hand
#   - the google-login module from this repository
#
# Build from the root of the repository:
#   docker build -f deploy/Dockerfile -t overleaf-personal .

# Release notes: https://docs.overleaf.com/on-premises/release-notes
FROM sharelatex/sharelatex:6.4.2

# TeX Live packages can only be added from the same yearly release as the one in
# the base image (2026). Once TeX Live 2027 is out, either move to a newer base
# image or build with
#   --build-arg TEXLIVE_REPOSITORY=https://ftp.math.utah.edu/pub/tex/historic/systems/texlive/2026/tlnet-final
ARG TEXLIVE_REPOSITORY=https://mirror.ctan.org/systems/texlive/tlnet
ARG TEXLIVE_SCHEME=scheme-full
RUN tlmgr option repository "$TEXLIVE_REPOSITORY" \
  && tlmgr update --self \
  && tlmgr install "$TEXLIVE_SCHEME" \
  && tlmgr path add

COPY services/web/modules/google-login/index.mjs /overleaf/services/web/modules/google-login/
COPY services/web/modules/google-login/app /overleaf/services/web/modules/google-login/app
COPY deploy/install-module.mjs /tmp/install-module.mjs
RUN cd /overleaf/services/web \
  && node /tmp/install-module.mjs /overleaf/services/web \
  && node app/src/infrastructure/Views.mjs \
  && rm /tmp/install-module.mjs
