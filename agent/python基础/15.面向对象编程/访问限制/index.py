'''
Author: harrio
Date: 2026-12-03 16:35:46
LastEditors: harrio
LastEditTime: 2026-12-03 16:41:08
Description: 
'''
# 在Class内部，可以有属性和方法，而外部代码可以通过直接调用实例变量的方法来操作数据，这样，就隐藏了内部的复杂逻辑。

# 如果要让内部属性不被外部访问，可以把属性的名称前加上两个下划线__，在Python中，实例的变量名如果以__开头，就变成了一个私有变量（private），只有内部可以访问，外部不能访问

class Student:
  def __init__(self, name, score):
    self.__name = name
    self.__score = score
  
  def print_score(self):
    print('%s: %s' % (self.__name, self.__score))
  
  # 还可以给Student类增加get_name和get_score这样的方法，让外部代码获取name和score属性：
  def get_name(self):
    return self.__name
  
  def get_score(self):
    return self.__score
  
  # 如果要让外部代码也能修改score属性怎么办？可以再给Student类增加set_score方法：
  def set_score(self, score):
    if 0 <= score <= 100:
      self.__score = score
    else:
      raise ValueError('bad score')
  
  # 原先那种直接通过bart.score = 99也可以修改，为什么要定义一个方法大费周折？因为在方法中，可以对参数做检查，避免传入无效的参数
    
harrio = Student('harrio', 85)  # 创建一个实例
print(harrio.get_name())  # 输出结果为 harrio
print(harrio.get_score())  # 输出结果为 85
harrio.print_score()  # 输出结果为 harrio: 85
harrio.set_score(90)  # 修改score属性
print(harrio.get_score())  # 输出结果为 90