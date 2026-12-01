export NEW_RELIC_CONFIG_FILE=config/newrelic.ini
export BLUEWARE_CONFIG_FILE=config/blueware.ini 

.PHONY: run test initdb dropdb gh_home_page gh_daily_page minify_static hash_static
run: initdb
	# DEBUG=1 python index.py
	python index.py

run-in-docker: initdb
	gunicorn -b 0.0.0.0:5000 -c config.py index:app

gh_daily_page:
	python publish.py daily

gh_home_page:
	#find output -maxdepth 1 -type f -delete
	rm -rf output/static
	python publish.py home
	cp -r static output/static
	cp static/ads.txt static/robots.txt static/llms.txt static/404.html static/sw.js output/
	ln -sf index.html output/hackernews  # backward compatibility
	ln -sf feed.xml output/feed
	ln -sf static/favicon.ico output/favicon.ico
	$(MAKE) hash_static
	$(MAKE) minify_static

test: initdb
	python -m unittest

dropdb:
	python -c 'from models import db; db.drop_all()'

initdb:
	python -c 'from db import init_db; init_db()'

setcron:
	while true; do sleep 600; curl -s -H "User-Agent: Update from internal" -L "http://localhost:$(PORT)/update" -X POST `[ -z $${HN_UPDATE_KEY} ] && echo '' || echo -d key=$${HN_UPDATE_KEY}`; done &

minify_static:
	@which minify > /dev/null || { sudo apt-get update; sudo apt-get install --no-install-recommends --yes minify; }
	# --match is a glob over the whole file name, so name the files in full. Keep whitespace, as the separators
	# in a story's meta line come from CSS and dropping the spaces around them would shift the line
	minify -v --type=text/html --html-keep-document-tags --html-keep-quotes --html-keep-end-tags --html-keep-whitespace -r output --match=index.html --match=zh.html -o .
	minify -v --type=text/css -r output --match='style*.css' -o .
	minify -v --type=application/javascript -r output --match='hn*.js' -o .

cssname = $(shell md5sum static/css/style.css | cut -c1-10)
jsname = $(shell md5sum static/js/hn.js | cut -c1-10)

output/static/css/style.$(cssname).css: output/static/css/style.css
	cp output/static/css/style.css output/static/css/style.$(cssname).css

output/static/js/hn.$(jsname).js: output/static/js/hn.js
	cp output/static/js/hn.js output/static/js/hn.$(jsname).js

hash_static: output/static/css/style.$(cssname).css output/static/js/hn.$(jsname).js output/index.html
	# Also rewrite stale hashes in archives, as old hashed files are gone with output/static
	find output -name '*.html' -print0 | xargs -0 sed -i 's/style\(\.[0-9a-f]\{10\}\)\?\.css/style.$(cssname).css/g'
	find output -name '*.html' -print0 | xargs -0 sed -i 's/hn\(\.[0-9a-f]\{10\}\)\?\.js/hn.$(jsname).js/g'