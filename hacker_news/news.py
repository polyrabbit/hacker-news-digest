import json
import logging
import os
import re
import time

import openai
from slugify import slugify

import config
import db.summary
import db.translation
from db.summary import Model
from hacker_news.llm import qwen
from hacker_news.llm.openai import summarize_by_openai_family, translate_by_openai_family, model_family
from page_content_extractor import parser_factory, ParseError
from page_content_extractor.html import HtmlContentExtractor
from page_content_extractor.http import session
from page_content_extractor.webimage import WebImage

logger = logging.getLogger(__name__)
hn_item_url = re.compile(r'https://news\.ycombinator\.com/item\?id=(\d+)')


class News:

    def __init__(self, rank=-1, title='', url='', comhead='', score='', author='',
                 author_link='', submit_time='', comment_cnt='', comment_url=''):
        self.rank = rank
        self.title = title.strip()
        self.url = url
        self.comhead = comhead
        self.score = score
        self.author = author
        self.author_link = author_link
        self.submit_time = submit_time
        self.comment_cnt = comment_cnt
        self.comment_url = comment_url
        self.summary = ''
        self.summarized_by: Model = Model.FULL
        self.favicon = ''
        self.image = None
        self.img_id = ''
        self.cache: db.Summary = db.Summary(url)

    def __repr__(self):
        return f'{self.rank} - {self.title} - {self.url} - {self.score} - {self.author}- {self.submit_time}'

    def get_image_url(self):
        if self.image and self.image.url:
            return self.image.url
        return ''

    def pull_content(self):
        try:
            self.cache = db.summary.get(self.url)
            if not self.title and hasattr(self.parser, 'title'):
                self.title = self.parser.title.strip()
            if self.cache.favicon:
                self.favicon = self.cache.favicon
            else:
                self.favicon = self.cache.favicon = self.parser.get_favicon_url()
            self.summary, self.summarized_by = self.summarize()
            self.cache.summary, self.cache.model = self.summary, self.summarized_by.value
            self.fetch_feature_image()
        except Exception as e:
            logger.exception('Failed to fetch %s, %s', self.url, e)
        if not self.summary:  # last resort, in case remote server is down
            self.summary, self.summarized_by = self.cache.summary, self.cache.get_summary_model()
        return db.summary.put(self.cache)

    @property
    def parser(self):  # lazy load
        if not hasattr(self, '_parser'):
            logger.info("#%d, fetching %s", self.rank, self.url)
            if m := hn_item_url.match(self.url):  # HN throttles item pages, but its API is reliable
                resp = session.get(f'https://hacker-news.firebaseio.com/v0/item/{m[1]}.json')
                resp.raise_for_status()
                if not (text := (resp.json() or {}).get('text')):  # keep the cached summary
                    raise ParseError(f'HN item {m[1]} has no text')
                self._parser = HtmlContentExtractor(f'<div class="toptext">{text}</div>', self.url)  # as on HN page
            else:
                self._parser = parser_factory(self.url)
        return self._parser

    def get_score(self) -> int:
        if isinstance(self.score, int):
            return self.score
        try:
            return int(self.score.strip())
        except:
            return 0

    def is_hiring_job(self) -> bool:
        return self.get_score() == 0 and not self.author and 'YC ' in self.title

    def slug(self):
        return slugify(self.title or 'no title')

    def summarize(self, content=None) -> (str, Model):
        # final summary
        if self.cache.get_summary_model().is_final():
            logger.info(f"Cache hit for {self.url}, model {self.cache.model}")
            return self.cache.summary, self.cache.get_summary_model()
        if content is None:
            # Replace consecutive spaces with a single space
            content = re.sub(r'\s+', ' ', self.parser.get_content(config.max_content_size))
            # From arxiv or pdf
            content = re.sub(r'^(abstract|summary):\s*', '', content,
                             flags=re.IGNORECASE).strip()
        if content.startswith('<iframe '):
            return content, Model.EMBED
        if len(content) <= config.summary_size:
            if self.cache.summary and self.cache.model != Model.FULL.value:
                logger.info(f'Use cached summary, discarding "{content[:1024]}"')
                return self.cache.summary, self.cache.get_summary_model()
            logger.info(
                f'No need to summarize since we have a small text of size {len(content)}')
            # Quoted as is, so skip a text of mostly symbols, likely ASCII art like the Advent of Code calendar
            if len(re.findall(r'[^\W\d_]', content)) * 2 < len(re.findall(r'[^\w\s]', content)):
                content = ''
            return content, Model.FULL

        summary = self.summarize_by_openai(content)
        if summary:
            return summary, model_family()
        if self.get_score() >= config.local_llm_score_threshold:  # Avoid slow local inference
            if Model.from_value(self.cache.model).local_llm() and self.cache.summary:
                logger.info(f'Cache hit for {self.url}, model {self.cache.model}')
                return self.cache.summary, self.cache.get_summary_model()
            summary = self.summarize_by_local_qwen(content)
            if summary:
                return summary, Model.LOCAL
        else:
            logger.info("Score %d is too small, ignore local llm", self.get_score())
        return content, Model.PREFIX

    def summarize_by_openai(self, content):
        if not openai.api_key:
            logger.info("OpenAI API key is not set")
            return ''
        if (self.get_score() < config.openai_score_threshold # Avoid expensive openai
                and not self.is_hiring_job()):
            logger.info("Score %d is too small, ignore openai", self.get_score())
            return ''

        try:
            return summarize_by_openai_family(content)
        except Exception as e:
            logger.exception(f'Failed to summarize using openai, key #{config.openai_key_index}, {e}')  # Make this error explicit in the log
            return ''

    def translate(self):
        if config.disable_translation:
            return
        # Prefix is raw page text and Embed is an iframe, only titles are worth translating for them
        summary = '' if self.summarized_by in (Model.PREFIX, Model.EMBED) else self.summary
        missing = {text for text in (self.title, summary) if text and not db.translation.exists(text, 'zh')}
        if not missing:
            return
        # The API is faster and better, the slow local Qwen only covers its failures, e.g. running out of quota
        translators = [translate_by_openai_family] if openai.api_key else []
        if local_qwen_ready():
            translators.append(qwen.translate_by_local_qwen)
        for translate in translators:
            start_time = time.time()
            try:  # Always translate both, as the title gives the summary context and vice versa
                translations = translate(self.title, summary)
            except Exception:
                logger.exception(f'Failed to {translate.__name__}')
                continue
            logger.info(f'took {time.time() - start_time}s to {translate.__name__}: {translations}')
            for source, target in zip((self.title, summary), translations):
                # Empty if the answer is cut off or malformed, leave it to the next translator
                if target and source in missing:  # keep existing ones stable
                    db.translation.add(source, target, 'zh')
                    missing.discard(source)
            if not missing:
                return

    def fetch_feature_image(self):
        if config.force_fetch_feature_image:
            logger.warning(f'Will force fetch feature image')
        elif self.cache.image_name is not None:
            if os.path.exists(os.path.join(config.image_dir, self.cache.image_name)):
                self.image = WebImage.from_json_str(self.cache.image_json)
                self.img_id = self.cache.image_name
                logger.info(f"Cache hit image {self.img_id}")
                return
            else:
                logger.info(f'{self.cache.image_name} not exist in {config.image_dir}')
        tm = self.parser.get_illustration()
        if tm:
            tm.try_compress()
            fname = tm.uniq_name()
            tm.save(os.path.join(config.image_dir, fname))
            self.image = tm
            self.cache.image_json = tm.to_json_str()
            self.img_id = fname
        self.cache.image_name = self.img_id  # tried but not found

    def summarize_by_local_qwen(self, content):
        if not local_qwen_ready():
            return ''
        start_time = time.time()
        try:
            summary = qwen.summarize_by_local_qwen(content)
        except Exception:
            logger.exception('Failed to summarize using local Qwen')
            return ''
        logger.info(f'took {time.time() - start_time}s to generate: {summary}')
        return summary


def local_qwen_ready():
    if config.disable_local_qwen:
        logger.info("Local Qwen is disabled by env DISABLE_LOCAL_QWEN=1")
        return False
    if not config.local_qwen_path:
        logger.info("Local Qwen is disabled because LOCAL_QWEN_PATH is not set")
        return False
    if not os.path.isfile(config.local_qwen_path):
        logger.warning("Local Qwen model does not exist: %s", config.local_qwen_path)
        return False
    return True
